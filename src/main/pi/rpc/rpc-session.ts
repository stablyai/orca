import type { PiRpcConnection, PiRpcSessionDeps } from './rpc-session-contracts'
import type { ProviderProcessLaunch } from '../../provider-process/provider-process-launch'
import { withStructuredHistoryInvocation } from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-invocation'
import type {
  StructuredAgentSessionAcquireInput,
  AgentSessionDispatchOutcome
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { providerTimelineSink } from '../../native-chat/agent-session-timeline/provider-timeline-plan'
import { JsonlRpcTimelineLane } from '../../jsonl-rpc/timeline-lane'
import { ReaderPauseHolds } from '../../jsonl-rpc/reader-pause-holds'
import { JsonlRpcAgentConnection } from '../../jsonl-rpc/agent-connection'
import { PiRpcTurns } from './rpc-turns'
import type { ProviderProcessExit } from '../../provider-process/managed-provider-process'
import { isSystemSessionEnding } from '../../crash-reporting/process-exits/expected-teardown-state'
import { mayBeWindowsSessionEnd } from './rpc-exit-classification'
import { PiRpcJoinedTurns } from './rpc-joined-turns'
import { PI_RPC_PEER_OPTIONS } from './prompts/rpc-prompt'
import { PiRpcDialogCallbacks } from './rpc-dialog-callbacks'
import { PiRpcOptionObservations, type PiRpcOptionWrite } from './options/rpc-options'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import type { StructuredAgentSessionProviderOpenResult } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { AgentSessionProviderHandleLink } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { PiRpcSessionStartup } from './rpc-session-startup'
import { receivePiReloadOutcome } from './rpc-reload-outcome'
import { PiHistoryCapture } from './history/rpc-history-capture'
import {
  closeFailedPiSession,
  createPiSessionBackgroundCompaction,
  drainPiExitTimeline,
  piBackgroundCompactionTurnHooks,
  piSessionEndedEvent
} from './rpc-failure-cleanup'
import type { PiBackgroundCompactionController } from './compaction/rpc-background-compaction'
import { trackPiProbeFolder } from './background-work/rpc-background-work-bridge'
import type { PiRelayedProcess } from './relay/pi-relay-launch'
import { isPiRelayReplay, piSessionKeptForQuit } from './relay/pi-relay-reattach'
import { capturePiMcpApp, forgetPiMcpAppTools } from '../mcp-apps/pi-mcp-apps'
import { writeMcpAppRow } from '../../native-chat/mcp-apps/mcp-app-row-write'
import { agentJournalItemKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalItemBody
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import type { BotToolServer } from '../../../shared/bot-tools'

export type { PiRpcConnection, PiRpcSessionDeps } from './rpc-session-contracts'

export class PiRpcSession {
  readonly connection: PiRpcConnection
  readonly lane: JsonlRpcTimelineLane
  readonly turns: PiRpcTurns
  readonly backgroundCompaction: PiBackgroundCompactionController
  private readonly joinedTurns: PiRpcJoinedTurns
  readonly dialogs: PiRpcDialogCallbacks
  readonly selected = new Map<string, string>()
  /** Hold sends from handover through settlement. */
  readonly heldSends = new Set<string>()
  readonly optionProof = {
    current: new Map<string, string>(),
    writes: new Map<string, PiRpcOptionWrite>()
  }
  private optionObservations = new PiRpcOptionObservations(
    this.optionProof,
    () => !this.requestedClose && !this.failure && !this.connection.closed
  )
  readonly startup: PiRpcSessionStartup
  readonly history = PiHistoryCapture.forSession(this, () => this.deps)
  openedLink: AgentSessionProviderHandleLink | null = null
  requestedClose = false
  private publishedExit = false
  /** What ended this child, once something did. */
  failure?: Error
  historyCatchUp?: AbortController
  private readonly startupFailure = Promise.withResolvers<never>()
  private exitDelivery: Promise<void> = Promise.resolve()
  private releaseExitHold?: () => void
  private releaseAfterExit?: () => void
  private readonly reading = new ReaderPauseHolds<'lane' | 'journal'>(() => this.connection)
  private unbindReadingControl?: () => void
  private readonly probeDirectory: string | null
  readonly endedBeforeAcquire: boolean

  get shrinksImages(): boolean {
    return this.resolvedLaunch.shrinksImages === true
  }

  /** The MCP servers this chat's Pi got, for MCP App resource and tool-call routing. */
  get mcpServers(): readonly BotToolServer[] {
    return this.resolvedLaunch.mcpServers ?? []
  }

  get cwd(): string {
    return this.resolvedLaunch.cwd
  }

  /** The launch env, whose `ORCA_MCP_TOKEN` a relayed server's header names. */
  get mcpEnv(): Readonly<Record<string, string>> {
    return this.resolvedLaunch.env ?? {}
  }

  constructor(
    readonly input: StructuredAgentSessionAcquireInput,
    readonly generation: string,
    launch: ProviderProcessLaunch,
    private readonly deps: PiRpcSessionDeps,
    private readonly resolvedLaunch: PiRpcResolvedLaunch,
    readonly resolvesConfig = false,
    readonly relayed?: PiRelayedProcess,
    private readonly isCurrentSession: () => boolean = () => true
  ) {
    void this.startupFailure.promise.catch(() => {})
    const sink = input.events && providerTimelineSink(input.events)
    if (!sink) {
      throw new Error('Pi structured chat requires the shared timeline sink')
    }
    this.endedBeforeAcquire = relayed?.reattached === true && relayed.agentExited
    this.probeDirectory = relayed
      ? relayed.probeDirectory
      : (resolvedLaunch.backgroundWork?.directory ?? null)
    this.backgroundCompaction = createPiSessionBackgroundCompaction(
      this,
      resolvedLaunch,
      this.probeDirectory,
      deps,
      this.isCurrentSession
    )
    this.lane = new JsonlRpcTimelineLane({
      sink,
      sessionId: input.identity.sessionId,
      agent: 'pi',
      generation,
      ...(relayed ? { requestGeneration: `relay:${relayed.child.relayId}` } : {}),
      namespace: input.identity.sessionId,
      ...this.reading.control('lane'),
      onFailed: (reason) => this.fail(new Error(reason)),
      onInputAccepted: (clientMessageId) =>
        this.settle(clientMessageId, this.joinedTurns.accepted(clientMessageId))
    })
    this.turns = new PiRpcTurns({
      lane: this.lane,
      generation,
      reattached: relayed?.reattached === true,
      endedReplay: relayed?.agentExited === true,
      replaying: relayed?.reattached ? () => isPiRelayReplay(relayed) : undefined,
      send: (frame) => this.connection.send(frame),
      rootExited: () => this.rootExited || !!relayed?.child.exited,
      request: (command, params, options) => this.connection.request(command, params, options),
      prepareStateObservation: () =>
        this.optionObservations.prepareState((current) =>
          this.startup.reportOptions(generation, current)
        ),
      accountDir: resolvedLaunch.env?.PI_CODING_AGENT_DIR,
      ...piBackgroundCompactionTurnHooks(this.backgroundCompaction),
      settled: (id, outcome) => this.settle(id, outcome),
      accepting: (id, opener) => this.joinedTurns.accepting(id, opener),
      idle: () => this.dialogs.cancelAll('turnEnded'),
      claimHistory: () => this.history.claim(),
      showsIdleRow: this.history.showsIdleRow,
      failed: (error) => this.fail(error),
      onToolEnd: (call) => this.captureMcpApp(call),
      diagnostic: (error) =>
        deps.logger.warn('Pi context usage could not be read', {
          scope: 'pi-context-usage',
          sessionId: input.identity.sessionId,
          error
        })
    })
    this.joinedTurns = new PiRpcJoinedTurns(this.turns, this.lane)
    this.dialogs = new PiRpcDialogCallbacks(
      this.lane,
      (frame) => this.connection.send(frame),
      (error) => {
        if (!relayed?.child.exited) {
          this.fail(error)
        }
      },
      this.probeDirectory,
      (evidence) => deps.onChildWorkEvidence?.(input.identity.sessionId, evidence, input.events)
    )
    this.connection = (
      deps.openConnection ??
      ((spec, handlers) => new JsonlRpcAgentConnection(relayed?.managed ?? spec, handlers))
    )(launch, {
      peer: PI_RPC_PEER_OPTIONS,
      onRecord: (frame) => {
        if (frame.type !== 'extension_ui_request') {
          this.turns.receive(frame)
        } else if (!receivePiReloadOutcome(frame, this)) {
          this.dialogs.receive(frame)
        }
      },
      onOversizedEvent: (type, prefix) => this.turns.skipped(type, prefix),
      onClose: (error) => this.fail(error),
      onDiagnostic: (message) =>
        deps.logger.warn(message, { scope: 'pi-rpc', sessionId: input.identity.sessionId }),
      onExit: (error, { expected, exit }) => {
        this.exitDelivery = this.exit(error, expected ? undefined : exit)
          .catch((cause: unknown) =>
            deps.logger.error('Pi exit publication failed', {
              scope: 'pi-exit',
              sessionId: input.identity.sessionId,
              error: cause
            })
          )
          .finally(() => this.releaseAfterExit?.())
      }
    })
    if (relayed?.reattached && this.connection.requestIdPrefix) {
      relayed.setReplyPrefix(this.connection.requestIdPrefix)
    }
    this.startup = new PiRpcSessionStartup(
      input,
      this.connection,
      deps,
      resolvesConfig,
      (state) => {
        this.backgroundCompaction.observeState(state)
        this.turns.usage.modelInForce(state.model ?? undefined)
        this.optionObservations.seed(state)
      },
      () => this.failure,
      this.startupFailure.promise,
      () => this.optionObservations.prepare(),
      relayed ? this : undefined,
      this.isCurrentSession
    )
  }

  async submit(...args: Parameters<PiRpcTurns['submit']>): ReturnType<PiRpcTurns['submit']> {
    const [clientMessageId] = args
    this.heldSends.add(clientMessageId)
    let outcome: AgentSessionDispatchOutcome | undefined
    try {
      return (outcome = await this.turns.submit(...args))
    } finally {
      if (outcome?.state !== 'admitted') {
        this.heldSends.delete(clientMessageId)
      }
    }
  }

  async open(signal: AbortSignal): Promise<StructuredAgentSessionProviderOpenResult> {
    this.startup.assertLive(signal)
    const result = await withStructuredHistoryInvocation(this, signal, (current) =>
      this.startup.run(this.resolvedLaunch, current)
    )
    this.startup.assertLive(signal, this.endedBeforeAcquire)
    // Startup replies stay readable; journal pressure paces only later output.
    if (!this.publishedExit) {
      this.unbindReadingControl = this.input.events?.bindReadingControl?.(
        this.reading.control('journal')
      )
    }
    this.openedLink = result.link ?? null
    this.history.start(this.startup.historyAnchor)
    this.startup.reportAfterOpen(this.generation, result.reportedOptions)
    return result
  }

  /** A read projects this child's held observations and successful controls. */
  async readOptions() {
    return this.optionObservations.read()
  }

  async close(requested = true): ReturnType<PiRpcConnection['close']> {
    this.historyCatchUp?.abort()
    this.releaseExitHold?.()
    this.requestedClose ||= requested
    const bgDrain = this.backgroundCompaction.closeAndDrain()
    if (!this.publishedExit && !piSessionKeptForQuit(this)) {
      this.dialogs.cancelAll('agentEnded')
    }
    const result = await this.connection.close()
    await bgDrain
    if (result.killDelivered && result.root !== 'exited') {
      await this.exit(new Error('Pi writer killed'))
    }
    return result
  }

  /** Snapshot the app a completed MCP tool call rendered, then revise its journal row. */
  private captureMcpApp(call: {
    toolCallId: string
    name: string
    input: unknown
    result: unknown
    body: AgentJournalItemBody
  }): void {
    const events = this.input.events
    const servers = this.resolvedLaunch.mcpServers
    const body = call.body
    if (
      !events?.tryReviseResolvedItemAndPublish ||
      !servers ||
      servers.length === 0 ||
      body.kind !== 'tool-call'
    ) {
      return
    }
    const open = this.lane.openTurnIdentity
    const turnScope: AgentJournalTurnScope = open
      ? { kind: 'turn', turnItemId: agentJournalItemKey(open) }
      : AGENT_JOURNAL_THREAD_SCOPE
    void capturePiMcpApp(
      this.input.identity.sessionId,
      servers,
      this.resolvedLaunch.cwd,
      this.mcpEnv,
      {
        name: call.name,
        input: call.input,
        result: call.result
      }
    )
      .then((mcpApp) => {
        if (!mcpApp) {
          return
        }
        writeMcpAppRow(
          events,
          this.lane.mcpAppRowIdentity(call.toolCallId),
          { ...body, mcpApp },
          { turnScope }
        )
      })
      .catch(() => {})
  }

  fail(error: Error): void {
    this.historyCatchUp?.abort(error)
    this.failure ??= error
    this.startupFailure.reject(this.failure)
    this.deps.logger.error('Pi RPC session failed', {
      scope: 'pi-rpc',
      sessionId: this.input.identity.sessionId,
      error
    })
    if (this.openedLink && !this.releaseExitHold) {
      closeFailedPiSession(this, this.deps.logger)
    }
  }

  get rootExited(): boolean {
    return this.connection.rootVerdict === 'exited'
  }

  drainObservedExit(): Promise<void> {
    this.releaseExitHold?.()
    return this.exitDelivery
  }

  retire(): Promise<void> {
    return new Promise((resolve) => {
      this.releaseAfterExit = () => {
        this.releaseAfterExit = undefined
        void this.lane.drained().then(() => {
          this.lane.dispose()
          resolve()
        })
      }
      if (this.publishedExit) {
        void this.drainObservedExit().then(() => this.releaseAfterExit?.())
      }
    })
  }

  private async exit(error: Error, exit?: ProviderProcessExit): Promise<void> {
    if (this.publishedExit) {
      return
    }
    this.historyCatchUp?.abort(error)
    this.publishedExit = true
    const observedAt = Date.now()
    forgetPiMcpAppTools(this.input.identity.sessionId)
    this.input.events?.observeExit?.(this.heldSends, observedAt)
    const cause = (this.failure ??= error)
    const holdExit =
      mayBeWindowsSessionEnd(exit) &&
      !this.requestedClose &&
      this.openedLink &&
      this.turns.hasRecoverableTurn
    this.dialogs.backgroundWork.end()
    this.backgroundCompaction.close()
    trackPiProbeFolder(this.probeDirectory, false)
    this.turns.end()
    if (holdExit) {
      // Windows can terminate Pi several seconds before session-end. Keep the running turn and lease for restart.
      if (!isSystemSessionEnding()) {
        this.lane.flush()
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 10_000)
          timer.unref()
          this.releaseExitHold = () => {
            clearTimeout(timer)
            resolve()
          }
        })
        this.releaseExitHold = undefined
      }
      if (isSystemSessionEnding()) {
        this.lane.finalize()
        this.unbindReadingControl?.()
        return
      }
    }
    // Withdrawing a pending question before confirmed shutdown would allow automatic continuation.
    this.dialogs.close(observedAt)
    // The lane is sealed once finalized, so the end event travels with the final transfer.
    this.lane.finalize({
      type: 'session.ended',
      verdict: { state: 'interrupted', completedAt: observedAt }
    })
    await drainPiExitTimeline({
      drained: () => this.lane.drained(),
      unbindReadingControl: this.unbindReadingControl,
      logger: this.deps.logger,
      sessionId: this.input.identity.sessionId
    })
    this.deps.onLifecycle(piSessionEndedEvent(this, error, cause, observedAt))
  }

  private settle(clientMessageId: string, outcome: AgentSessionDispatchOutcome): void {
    this.heldSends.delete(clientMessageId)
    this.deps.onSettled({
      sessionId: this.input.identity.sessionId,
      clientMessageId,
      fence: this.input.fence,
      outcome
    })
  }
}
