import { randomUUID } from 'node:crypto'
import { JsonlRpcAgentExitError } from '../../jsonl-rpc/agent-connection'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionOptionsResult } from '../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import { AgentSessionAcquisitionRefusal } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderOpenResult } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import {
  unpickedSessionConfiguredChoice,
  withLiveCatalogListing
} from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { piRpcProviderLink } from './launch/rpc-provider-link'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import { piModelOptionId } from './options/rpc-model-options'
import {
  readPiRpcCommands,
  readPiRpcCommandsUpdate,
  readPiRpcSessionOptions
} from './options/rpc-options'
import { piRpcStateSchema, type PiRpcState } from './rpc-protocol'
import type { PiRpcConnection, PiRpcSessionDeps } from './rpc-session-contracts'
import { catchUpPiSession } from './history/rpc-history-catch-up'
import type { PiHistoryAnchor } from './history/rpc-history-capture'
import { decodePiHistoryClaim, encodePiHistoryClaim } from './history/rpc-history-journal-view'
import { reattachKeptPiSession } from './relay/pi-relay-reattach'
import type { PiRpcSession } from './rpc-session'

/** The pushed list repeats until command metadata changes; an equal list needs no republish. */
function sameCommands(
  before: readonly AgentSessionSlashCommand[] | undefined,
  after: readonly AgentSessionSlashCommand[]
): boolean {
  if (!before || before.length !== after.length) {
    return false
  }
  return before.every((command, index) => {
    const next = after[index]
    return (
      next !== undefined &&
      command.name === next.name &&
      command.kind === next.kind &&
      command.kindUnspecified === next.kindUnspecified &&
      command.description === next.description
    )
  })
}

export class PiRpcSessionStartup {
  commands?: AgentSessionSlashCommand[]
  /** Continue capture only from a claim reconciled to Pi's current leaf. */
  historyAnchor?: PiHistoryAnchor
  /** Bumped by every pushed list, so a reply to a read begun before it is discarded. */
  private commandsRevision = 0
  private commandsReported = false

  constructor(
    private readonly input: StructuredAgentSessionAcquireInput,
    private readonly connection: PiRpcConnection,
    private readonly deps: PiRpcSessionDeps,
    /** A new Pi session starts on its config's model; a resumed or forked one keeps its own. */
    private readonly resolvesConfig: boolean,
    private readonly setState: (state: PiRpcState) => void,
    private readonly failedCause: () => Error | undefined,
    private readonly failed: Promise<never>,
    private readonly prepareObservation: () => (options: AgentSessionOptionsResult) => boolean,
    private readonly reattachSession?: PiRpcSession,
    private readonly isCurrent: () => boolean = () => true
  ) {}

  async run(
    launch: PiRpcResolvedLaunch,
    signal: AbortSignal
  ): Promise<StructuredAgentSessionProviderOpenResult> {
    if (this.reattachSession?.relayed?.reattached) {
      return reattachKeptPiSession(this.reattachSession, this.deps, launch, signal, {
        setState: this.setState,
        setHistoryAnchor: (anchor) => {
          this.historyAnchor = anchor
        },
        assertLive: (current) => this.assertLive(current),
        isCurrent: () => this.isCurrent(),
        wait: (promise, current) => this.wait(promise, current),
        notSignedIn: () => this.notSignedIn()
      })
    }
    const answer = await this.wait(
      this.connection.request('get_state', {}, { timeoutMs: null }),
      signal
    )
    this.assertLive(signal)
    const state = piRpcStateSchema.parse(answer)
    if (state.model?.provider === 'unknown') {
      throw this.notSignedIn()
    }
    const link = piRpcProviderLink(
      launch,
      state.sessionFile,
      this.input.fence,
      randomUUID(),
      Date.now()
    )
    this.setState(state)
    // Replacement sessions cannot inherit the prior conversation's history claim.
    const continued = launch.sessionFile !== undefined || launch.forkFile !== undefined
    const history = await this.wait(
      catchUpPiSession({
        connection: this.connection,
        sessionId: this.input.identity.sessionId,
        sessionFile: state.sessionFile,
        lineage: new Set([...(launch.lineage ?? []), state.sessionFile]),
        claim: continued ? decodePiHistoryClaim(launch.previous?.handle.resumeCursor) : null,
        sink: this.input.events,
        signal,
        assertCurrent: () => this.assertLive(signal),
        logger: this.deps.logger,
        agent: this.deps.family?.agent
      }),
      signal
    )
    this.assertLive(signal)
    if (history.current) {
      this.historyAnchor = { entry: history.claim?.entry ?? null }
    }
    const current: AgentSessionOptionsResult['current'] = {
      model: state.model ? piModelOptionId(state.model.provider, state.model.id) : '',
      ...(state.thinkingLevel ? { effort: state.thinkingLevel } : {})
    }
    this.assertLive(signal)
    current.confirmed = [...(current.model ? ['model'] : []), ...(current.effort ? ['effort'] : [])]
    const claimed = history.claim
      ? { ...link, handle: { ...link.handle, resumeCursor: encodePiHistoryClaim(history.claim) } }
      : link
    return { link: claimed, reportedOptions: current }
  }

  reportAfterOpen(generation: string, opening: AgentSessionOptionsResult['current']): void {
    if (this.reattachSession?.endedBeforeAcquire) {
      return
    }
    this.commandsReported = true
    void this.readAfterOpen(generation, opening).catch((error: unknown) =>
      this.warn('Pi startup reports failed', 'pi-startup-reports', error)
    )
  }

  /** After the open: the listing and the `/` commands reach the host as later reports, and a read
   *  that fails only leaves the chat without them. */
  private async readAfterOpen(
    generation: string,
    opening: AgentSessionOptionsResult['current']
  ): Promise<void> {
    let observe: ((options: AgentSessionOptionsResult) => boolean) | undefined
    const options = await this.readListing(() => {
      observe = this.prepareObservation()
    })
    if (options && !this.failedCause() && !this.connection.closed && this.isCurrent()) {
      const adopted = observe?.(options) === true
      // What it started on names its config's default once; a later switch teaches nothing.
      const { catalogListing } = withLiveCatalogListing(
        options,
        unpickedSessionConfiguredChoice({
          resolvesConfig: this.resolvesConfig,
          picked: new Set(Object.keys(this.input.options ?? {})),
          models: options.models,
          current: opening
        })
      )
      this.reportOptions(generation, adopted ? options.current : {}, catalogListing)
    }
    if (this.failedCause() || this.connection.closed || !this.isCurrent()) {
      return
    }
    await this.readCommands()
  }

  reportOptions(
    generation: string,
    reportedOptions: AgentSessionOptionsResult['current'],
    catalogListing?: ReturnType<typeof withLiveCatalogListing>['catalogListing']
  ): void {
    this.deps.onLifecycle({
      type: 'options-reported',
      sessionId: this.input.identity.sessionId,
      fence: this.input.fence,
      acquisitionGeneration: generation,
      reportedOptions,
      ...(catalogListing ? { catalogListing } : {})
    })
  }

  private async readListing(
    beforeStateRead: () => void
  ): Promise<AgentSessionOptionsResult | undefined> {
    try {
      return await readPiRpcSessionOptions(
        this.connection,
        beforeStateRead,
        this.deps.family?.agent
      )
    } catch (error) {
      this.warn('Pi options could not be read', 'pi-options', error)
      return undefined
    }
  }

  applyCommandsUpdate(frame: unknown): void {
    const commands = readPiRpcCommandsUpdate(frame)
    if (commands) {
      this.acceptCommandsUpdate(commands)
    }
  }

  /** OMP pushes a newer list, possibly while the initial read is in flight (or before it runs). */
  acceptCommandsUpdate(commands: AgentSessionSlashCommand[]): void {
    if (this.failedCause() || this.connection.closed || !this.isCurrent()) {
      return
    }
    const changed = !sameCommands(this.commands, commands)
    this.commands = commands
    this.commandsRevision += 1
    if (changed && this.commandsReported) {
      this.input.events?.publish()
    }
  }

  async readCommands(): Promise<void> {
    const revision = this.commandsRevision
    try {
      const result = await readPiRpcCommands(
        this.connection,
        this.deps.family?.commandsRequest ?? 'get_commands'
      )
      if (this.failedCause() || this.connection.closed || !this.isCurrent()) {
        return
      }
      // A list pushed after this read began is newer than its reply.
      if (this.commandsRevision !== revision) {
        return
      }
      this.commands = result.commands
      this.input.events?.publish()
    } catch (error) {
      this.warn('Pi commands could not be read', 'pi-commands', error)
    }
  }

  assertLive(signal: AbortSignal, allowExited = false): void {
    const failure = this.failedCause()
    if (failure && !(allowExited && failure instanceof JsonlRpcAgentExitError)) {
      throw failure
    }
    if (signal.aborted || (!allowExited && this.connection.closed) || !this.isCurrent()) {
      throw new Error('Pi closed while starting')
    }
  }

  private wait<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
    // Race the raw reply so a received refusal precedes a close from the same input frame.
    return waitForPromiseWithSignal(Promise.race([promise, this.failed]), signal)
  }

  private notSignedIn(): AgentSessionAcquisitionRefusal {
    return withProviderDiagnostic(
      new AgentSessionAcquisitionRefusal(
        'Pi has no authenticated model provider available.',
        'notSignedIn'
      ),
      providerDiagnostic('Pi has no authenticated model provider available.', 'person')
    )
  }

  private warn(message: string, scope: string, error: unknown, fields = {}): void {
    this.deps.logger.warn(message, {
      scope,
      sessionId: this.input.identity.sessionId,
      error,
      ...fields
    })
  }
}
