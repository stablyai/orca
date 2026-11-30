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
import { piExitFailure } from './rpc-exit-classification'
import { PiRpcTurns } from './rpc-turns'
import { PiRpcJoinedTurns } from './rpc-joined-turns'
import { PI_RPC_PEER_OPTIONS } from './prompts/rpc-prompt'
import { PiRpcDialogCallbacks } from './rpc-dialog-callbacks'
import { PiRpcOptionObservations, type PiRpcOptionWrite } from './options/rpc-options'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import type { StructuredAgentSessionProviderOpenResult } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import type { AgentSessionProviderHandleLink } from '../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { PiRpcSessionStartup } from './rpc-session-startup'
import { PiHistoryCapture } from './history/rpc-history-capture'
import { closeFailedPiSession } from './rpc-failure-cleanup'
import { piRelayedTurnDeps, type PiRelayedRun } from './relay/pi-relay-launch'
import { carryOnKeptPi } from './relay/pi-relay-kept-turn'

export type { PiRpcConnection, PiRpcSessionDeps } from './rpc-session-contracts'

export class PiRpcSession {
  readonly connection: PiRpcConnection
  readonly lane: JsonlRpcTimelineLane
  readonly turns: PiRpcTurns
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
  private releaseAfterExit?: () => void
  private readonly reading = new ReaderPauseHolds<'lane' | 'journal'>(() => this.connection)
  private unbindReadingControl?: () => void

  get shrinksImages(): boolean {
    return this.resolvedLaunch.shrinksImages === true
  }

  constructor(
    readonly input: StructuredAgentSessionAcquireInput,
    readonly generation: string,
    launch: ProviderProcessLaunch,
    private readonly deps: PiRpcSessionDeps,
    private readonly resolvedLaunch: PiRpcResolvedLaunch,
    /** A new Pi session starts on its config's model; a resumed or forked one keeps its own. */
    readonly resolvesConfig = false,
    /** Pi under the terminal daemon, maybe kept running from before this app started. */
    readonly relayed: PiRelayedRun | null = null
  ) {
    void this.startupFailure.promise.catch(() => {})
    const child = relayed?.relayed.child
    const gone = () => this.startupFailure.reject(new Error('Pi exited while its chat reconnected'))
    if (child?.parkedEnd) {
      gone()
    }
    child?.once('ended-while-held', gone)
    const sink = input.events && providerTimelineSink(input.events)
    if (!sink) {
      throw new Error('Pi structured chat requires the shared timeline sink')
    }
    this.lane = new JsonlRpcTimelineLane({
      sink,
      sessionId: input.identity.sessionId,
      agent: 'pi',
      generation,
      // A kept agent's dialogs are the same requests whichever app shows them.
      ...(relayed ? { requestGeneration: relayed.processGeneration } : {}),
      namespace: input.identity.sessionId,
      ...this.reading.control('lane'),
      onFailed: (reason) => this.fail(new Error(reason)),
      onInputAccepted: (clientMessageId) =>
        this.settle(clientMessageId, this.joinedTurns.accepted(clientMessageId))
    })
    this.turns = new PiRpcTurns({
      lane: this.lane,
      generation,
      ...(relayed ? piRelayedTurnDeps(relayed) : {}),
      send: (frame) => this.connection.send(frame),
      request: (command, params, options) => this.connection.request(command, params, options),
      prepareStateObservation: () =>
        this.optionObservations.prepareState((current) =>
          this.startup.reportOptions(generation, current)
        ),
      settled: (id, outcome) => this.settle(id, outcome),
      accepting: (id, opener) => this.joinedTurns.accepting(id, opener),
      idle: () => this.dialogs.cancelAll(),
      turnEnded: () => {
        this.history.turnEnded()
        // A quit's hand-off can't ask the bridge, so it hands on what the last turn's end found.
        if (relayed) {
          void this.dialogs.backgroundWork.confirmIdle()
        }
      },
      failed: (error) => this.fail(error),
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
      (error) => this.fail(error),
      relayed ? relayed.backgroundDirectory : (resolvedLaunch.backgroundWork?.directory ?? null),
      (evidence) => deps.onChildWorkEvidence?.(input.identity.sessionId, evidence, input.events)
    )
    this.connection = (
      deps.openConnection ?? ((spec, handlers) => new JsonlRpcAgentConnection(spec, handlers))
    )(launch, {
      peer: relayed ? { ...PI_RPC_PEER_OPTIONS, idScope: relayed.idScope } : PI_RPC_PEER_OPTIONS,
      ...(relayed ? { process: relayed.relayed.managed } : {}),
      onRecord: (frame) =>
        frame.type === 'extension_ui_request'
          ? this.dialogs.receive(frame)
          : this.turns.receive(frame),
      onOversizedEvent: (type, prefix) => this.turns.skipped(type, prefix),
      onClose: (error) => this.fail(error),
      onDiagnostic: (message) =>
        deps.logger.warn(message, { scope: 'pi-rpc', sessionId: input.identity.sessionId }),
      onExit: (error) => {
        this.exitDelivery = this.exit(error)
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
    this.startup = new PiRpcSessionStartup(
      input,
      this.connection,
      deps,
      resolvesConfig,
      (state) => {
        this.lane.apply(this.turns.context.setModel(state.model ?? undefined, Date.now()))
        this.optionObservations.seed(state)
        // A kept agent's queued prompts are an earlier app's: their echoes take none of this app's.
        if (this.relayed?.relayed.reattached) {
          this.turns.heldEarlierPrompts(state.pendingMessageCount ?? 0)
        }
      },
      () => this.failure,
      this.startupFailure.promise,
      () => this.optionObservations.prepare()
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
    const kept = this.relayed?.relayed.reattached === true
    const result = await withStructuredHistoryInvocation(this, signal, (current) =>
      this.startup.run(this.resolvedLaunch, current, kept)
    )
    this.startup.assertLive(signal)
    // Startup replies stay readable; journal pressure paces only later output.
    if (!this.publishedExit) {
      this.unbindReadingControl = this.input.events?.bindReadingControl?.(
        this.reading.control('journal')
      )
    }
    this.openedLink = result.link ?? null
    this.history.start(this.startup.historyAnchor)
    this.startup.reportAfterOpen(this.generation, result.reportedOptions)
    if (this.relayed) {
      await carryOnKeptPi(this, this.relayed, this.deps)
    }
    return result
  }

  /** A read projects this child's held observations and successful controls. */
  async readOptions() {
    return this.optionObservations.read()
  }

  async close(requested = true): ReturnType<PiRpcConnection['close']> {
    this.historyCatchUp?.abort()
    this.requestedClose ||= requested
    // An agent handed to the daemon at quit keeps its dialogs for the next app to show.
    if (!this.relayed?.relayed.child.handedOff) {
      this.dialogs.cancelAll()
    }
    const result = await this.connection.close()
    if (result.killDelivered && result.root !== 'exited') {
      await this.exit(new Error('Pi writer killed'))
    }
    return result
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
    if (!this.openedLink) {
      return
    }
    closeFailedPiSession(this, this.deps.logger)
  }

  drainObservedExit(): Promise<void> {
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
        void this.exitDelivery.then(() => this.releaseAfterExit?.())
      }
    })
  }

  private async exit(error: Error): Promise<void> {
    if (this.publishedExit) {
      return
    }
    this.historyCatchUp?.abort(error)
    this.publishedExit = true
    const observedAt = Date.now()
    this.input.events?.observeExit?.(this.heldSends, observedAt)
    const cause = (this.failure ??= error)
    this.dialogs.close()
    this.turns.end()
    // The lane is sealed once finalized, so the end event travels with the final transfer.
    this.lane.finalize({
      type: 'session.ended',
      verdict: { state: 'interrupted', completedAt: observedAt }
    })
    let timer: ReturnType<typeof setTimeout> | undefined
    await Promise.race([
      this.lane.drained(),
      new Promise<void>((resolve) => {
        timer = setTimeout(() => {
          this.deps.logger.warn('Pi final timeline did not drain before exit publication', {
            scope: 'pi-exit-drain',
            sessionId: this.input.identity.sessionId
          })
          resolve()
        }, 2_000)
        timer.unref()
      })
    ]).finally(() => {
      clearTimeout(timer)
      // Final transfer must not treat an already received backlog as startup work.
      this.unbindReadingControl?.()
    })
    this.deps.onLifecycle({
      type: 'ended',
      ...(this.connection.lastCloseResult?.killDelivered && this.connection.rootVerdict !== 'exited'
        ? { deathEvidenceKind: 'kill-delivered' as const }
        : {}),
      sessionId: this.input.identity.sessionId,
      fence: this.input.fence,
      acquisitionGeneration: this.generation,
      observedAt,
      cause: this.requestedClose ? 'requested-close' : 'unexpected-exit',
      reason: cause.message,
      failure: piExitFailure(error, cause)
    })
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
