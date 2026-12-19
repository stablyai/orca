import { randomUUID } from 'node:crypto'
import { JsonlRpcAgentExitError } from '../../jsonl-rpc/agent-connection'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import {
  providerDiagnostic,
  withProviderDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import type { AgentSessionOptionsResult } from '../../../shared/agent-session/options/protocol/agent-session-options-result'
import type { AgentSessionSlashCommand } from '../../../shared/agent-session/agent-session-wire'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { AgentSessionAcquisitionRefusal } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import type { StructuredAgentSessionAcquireInput } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionProviderOpenResult } from '../../native-chat/agent-session-wire/startup/structured-agent-session-provider-open-contract'
import {
  unpickedSessionConfiguredChoice,
  withLiveCatalogListing
} from '../../native-chat/agent-model-catalog/agent-model-catalog-entry'
import { piRpcProviderLink, type PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import { piModelOptionId } from './options/rpc-model-options'
import { readPiRpcCommands, readPiRpcSessionOptions } from './options/rpc-options'
import { piRpcStateSchema, type PiRpcState } from './rpc-protocol'
import type { PiRpcConnection, PiRpcSessionDeps } from './rpc-session-contracts'
import { catchUpPiSession } from './history/rpc-history-catch-up'
import type { PiHistoryAnchor } from './history/rpc-history-capture'
import { decodePiHistoryClaim, encodePiHistoryClaim } from './history/rpc-history-journal-view'
import { reattachKeptPiSession } from './relay/pi-relay-reattach'
import type { PiRpcSession } from './rpc-session'

export class PiRpcSessionStartup {
  commands?: AgentSessionSlashCommand[]
  /** Continue capture only from a claim reconciled to Pi's current leaf. */
  historyAnchor?: PiHistoryAnchor
  private refreshingCommands?: Promise<boolean>
  private queuedCommandRefresh = false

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
        logger: this.deps.logger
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
      return await readPiRpcSessionOptions(this.connection, beforeStateRead)
    } catch (error) {
      this.warn('Pi options could not be read', 'pi-options', error)
      return undefined
    }
  }

  /** False when the chat is still live but its controls could not be re-read after a reload. */
  async refreshAfterReload(generation: string): Promise<boolean> {
    if (this.failedCause() || this.connection.closed || !this.isCurrent()) {
      return true
    }
    let observe: ((options: AgentSessionOptionsResult) => boolean) | undefined
    const options = await this.readListing(() => {
      observe = this.prepareObservation()
    })
    if (options && !this.failedCause() && !this.connection.closed && this.isCurrent()) {
      const adopted = observe?.(options) === true
      const { catalogListing } = withLiveCatalogListing(options)
      this.reportOptions(generation, adopted ? options.current : {}, catalogListing)
    }
    if (this.failedCause() || this.connection.closed || !this.isCurrent()) {
      return true
    }
    const commandsRead = await this.refreshCommands()
    return options !== undefined && commandsRead
  }

  /** False when the read failed while the chat is still live, so callers can say the list is old. */
  async refreshCommands(): Promise<boolean> {
    if (this.failedCause() || this.connection.closed || !this.isCurrent()) {
      return true
    }
    if (this.refreshingCommands) {
      this.queuedCommandRefresh = true
      return await this.refreshingCommands
    }
    const run = (async () => {
      let read = true
      do {
        this.queuedCommandRefresh = false
        read = await this.readCommands(true)
      } while (
        this.queuedCommandRefresh &&
        !this.failedCause() &&
        !this.connection.closed &&
        this.isCurrent()
      )
      return read
    })()
    this.refreshingCommands = run
    try {
      return await run
    } finally {
      if (this.refreshingCommands === run) {
        this.refreshingCommands = undefined
      }
    }
  }

  private async readCommands(publishQuiet = false): Promise<boolean> {
    try {
      const result = await readPiRpcCommands(this.connection)
      if (this.failedCause() || this.connection.closed || !this.isCurrent()) {
        return true
      }
      if (
        this.commands !== undefined &&
        JSON.stringify(this.commands) === JSON.stringify(result.commands)
      ) {
        return true
      }
      this.commands = result.commands
      this.input.events?.publish(publishQuiet ? { activity: false } : undefined)
      return true
    } catch (error) {
      this.warn('Pi commands could not be read', 'pi-commands', error)
      return Boolean(this.failedCause()) || this.connection.closed || !this.isCurrent()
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
