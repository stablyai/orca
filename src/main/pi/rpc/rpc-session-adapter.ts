import { stopAgentSessionProviderRoot } from '../../native-chat/agent-session-wire/termination/structured-agent-session-provider-exit-proof'
import { randomUUID } from 'node:crypto'
import { waitForPromiseWithSignal } from '../../../shared/concurrency/abort-signal-reason'
import '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import * as provider from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import * as acquisition from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { ProviderAcquisitionStarts } from '../../provider-process/provider-acquisition-starts'
import { piStartExitError } from './rpc-exit-classification'
import { compactPiRpcSession } from './rpc-compaction'
import { buildPiRpcLaunch } from './launch/rpc-launch'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import { PiRpcSession, type PiRpcSessionDeps, type PiRpcConnection } from './rpc-session'
import { dispatchPiRpcMessage } from './rpc-message-dispatch'
import { piAcquireFailure } from './rpc-startup-outcome'
import { openPiStart, watchPiStartExit, capturePiProcessIdentity } from './rpc-startup-open'
import { AgentSessionStartEndings } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { applyPiRpcSessionOption } from './options/rpc-options'
import { supportsSupervisedProviderChildLocation } from '../../provider-process/supervised-provider-child-location'
import { launchRelayedPi, type PiRelayedRun } from './relay/pi-relay-launch'
import { piRelayBackgroundWork } from './relay/pi-relay-background-folder'
import { piRelayOpenWork } from './relay/pi-relay-markers'

export type PiRpcSessionAdapterDeps = PiRpcSessionDeps & {
  resolveLaunch: (input: {
    [K in 'identity' | 'spawnToken']: StructuredAgentSessionAcquireInput[K]
  }) => Promise<PiRpcResolvedLaunch>
  readProcessStartTime?: (pid: number) => Promise<number | null>
}

export class PiRpcSessionAdapter implements StructuredAgentSessionAdapter {
  private readonly sessions = new Map<string, PiRpcSession>()
  private readonly acquiring = new Set<string>()
  private readonly starts = new ProviderAcquisitionStarts<PiRpcConnection>()
  private readonly retiring = new Set<Promise<void>>()
  private readonly endings = new AgentSessionStartEndings()
  constructor(private readonly deps: PiRpcSessionAdapterDeps) {}

  supportsLocation = supportsSupervisedProviderChildLocation
  supportsCreate: NonNullable<StructuredAgentSessionAdapter['supportsCreate']> = (
    location,
    agent
  ) => agent === 'pi' && this.supportsLocation(location)

  async acquire(input: StructuredAgentSessionAcquireInput): Promise<AgentSessionAcquisition> {
    const id = input.identity.sessionId
    if (this.acquiring.has(id)) {
      throw new provider.AgentSessionPreSpawnError(new Error('Pi session already owns a child'))
    }
    this.acquiring.add(id)
    const attempt = this.starts.begin(input.signal)
    let session: PiRpcSession | undefined
    try {
      if (attempt.signal.aborted) {
        throw new provider.AgentSessionPreSpawnError(new Error('Pi closed while starting'))
      }
      if (!(await this.starts.stopFailed(id))) {
        throw new acquisition.AgentSessionAcquisitionExitUnprovenError(
          new Error('Previous Pi start has not exited')
        )
      }
      this.acknowledgeSessionRelease(id)
      if (this.sessions.has(id)) {
        throw new provider.AgentSessionPreSpawnError(new Error('Pi session already owns a child'))
      }
      let launch: PiRpcResolvedLaunch
      try {
        launch = await waitForPromiseWithSignal(
          this.deps.resolveLaunch({ identity: input.identity, spawnToken: input.spawnToken }),
          attempt.signal
        )
      } catch (error) {
        // A start withdrawn while resolving is a close, not a failed preparation.
        throw attempt.signal.aborted
          ? new provider.AgentSessionPreSpawnError(error)
          : provider.launchPreparationFailure(error)
      }
      if (attempt.signal.aborted) {
        throw new provider.AgentSessionPreSpawnError(new Error('Pi closed while starting'))
      }
      const generation = randomUUID()
      // A kept agent's bridge folder is named apart, so no app run's exit reclaims it.
      launch = piRelayBackgroundWork(launch)
      const spec = buildPiRpcLaunch(launch)
      const relayed = await this.launchRelayed(input, launch, spec, generation)
      if (attempt.signal.aborted) {
        // The chat closed meanwhile: its agent ends here (during quit, a kept one goes back instead).
        void relayed?.relayed.managed.close().catch(() => undefined)
        throw new provider.AgentSessionPreSpawnError(new Error('Pi closed while starting'))
      }
      const fresh = !launch.sessionFile && !launch.forkFile
      session = new PiRpcSession(input, generation, spec, this.deps, launch, fresh, relayed)
      this.sessions.set(id, session)
      watchPiStartExit(session, input, this.endings)
      this.starts.track(attempt, session.connection)
      const process = await capturePiProcessIdentity(session, input, this.deps.readProcessStartTime)
      if (session.connection.closed || attempt.signal.aborted) {
        const ending = attempt.signal.aborted ? undefined : this.endings.get(id, session.generation)
        throw ending ?? new Error('Pi exited while starting')
      }
      return {
        process,
        acquisitionGeneration: session.generation
      }
    } catch (error) {
      if (!session) {
        throw error instanceof provider.AgentSessionPreSpawnError ||
          error instanceof acquisition.AgentSessionAcquisitionExitUnprovenError
          ? error
          : new provider.AgentSessionPreSpawnError(error)
      }
      this.endings.retire(id, session.generation)
      const result = await session.close(false).catch(() => null)
      const exited = piStartExitError(error, session.connection, result)
      if (exited) {
        throw piAcquireFailure(exited)
      }
      this.starts.retainFailed(id, session.connection)
      throw new acquisition.AgentSessionAcquisitionExitUnprovenError(error)
    } finally {
      this.starts.end(attempt)
      this.acquiring.delete(id)
    }
  }

  /** Under the terminal daemon where it can keep Pi running; null launches Pi here, as before. */
  private async launchRelayed(
    input: StructuredAgentSessionAcquireInput,
    launch: PiRpcResolvedLaunch,
    spec: ReturnType<typeof buildPiRpcLaunch>,
    generation: string
  ): Promise<PiRelayedRun | null> {
    if (this.deps.openConnection) {
      return null
    }
    return launchRelayedPi({
      chatKey: input.identity.sessionId,
      launch: spec,
      generation,
      backgroundDirectory: launch.backgroundWork?.directory ?? null,
      appBound: launch.appBoundGrants === true
    })
  }

  /** What a chat handed to the daemon at quit still has running, for its detached idle stop. */
  relayOpenWork: NonNullable<StructuredAgentSessionAdapter['relayOpenWork']> = (id, turn) => {
    const session = this.sessions.get(id)
    return session?.relayed
      ? piRelayOpenWork({
          turn,
          compaction: session.turns.compaction.running,
          subagents: session.dialogs.liveSubagents(),
          background: session.dialogs.backgroundWork.heldWork
        })
      : null
  }

  open: NonNullable<StructuredAgentSessionAdapter['open']> = (input) =>
    openPiStart(this.sessions, this.endings, input)

  dispatch: StructuredAgentSessionAdapter['dispatch'] = async (input) => {
    const session = this.session(input.sessionId, input.fence)
    return dispatchPiRpcMessage(
      session,
      input,
      this.deps.logger,
      () => this.sessions.get(input.sessionId) === session
    )
  }

  compact: NonNullable<StructuredAgentSessionAdapter['compact']> = async (input) =>
    compactPiRpcSession(this.session(input.sessionId, input.fence), input.command)

  cancelTurn: StructuredAgentSessionAdapter['cancelTurn'] = async (input) => {
    const session = this.session(input.sessionId, input.fence)
    const turnId = await (input.resolveLiveTurnId?.() ?? session.lane.openTurnId)
    if (input.turnId !== undefined && input.turnId !== turnId) {
      return { cancelled: false }
    }
    if (!turnId && !session.turns.holdsDispatch) {
      return { cancelled: false }
    }
    session.turns.stop()
    session.dialogs.cancelAll()
    await session.connection.request('abort', {}, { timeoutMs: 2_000 })
    return { cancelled: true, ...(turnId ? { turnId } : {}) }
  }
  awaitStoppedRequestEnd: NonNullable<StructuredAgentSessionAdapter['awaitStoppedRequestEnd']> =
    async (id, at) => {
      const session = this.sessions.get(id)
      const turn = session?.lane.openTurnId
      if (!session) {
        return
      }
      let timer: ReturnType<typeof setTimeout> | undefined
      try {
        if (turn) {
          await Promise.race([
            session.lane.whenTurnLeaves(turn),
            new Promise<void>((resolve) => {
              timer = setTimeout(resolve, Math.max(0, at + 2_000 - Date.now()))
              timer.unref()
            })
          ])
        }
      } finally {
        clearTimeout(timer)
      }
      try {
        await session.connection.request('get_state', {}, { timeoutMs: 1_000 })
      } catch (error) {
        this.deps.logger.warn('Pi checkpoint could not be read before stopping', {
          scope: 'pi-stop-checkpoint',
          sessionId: id,
          error
        })
      }
    }
  routePromptCancel(): { kind: 'dismiss' } {
    return { kind: 'dismiss' }
  }
  dismissPrompt: NonNullable<StructuredAgentSessionAdapter['dismissPrompt']> = (input) =>
    this.session(input.sessionId, input.fence).dialogs.respond(
      input.itemId,
      null,
      input.commit,
      input.answer
    )
  answerPrompt: StructuredAgentSessionAdapter['answerPrompt'] = (input) =>
    this.session(input.sessionId, input.fence).dialogs.respond(
      input.itemId,
      input.response,
      input.commit
    )
  setOption: StructuredAgentSessionAdapter['setOption'] = (input) => {
    const session = this.session(input.sessionId, input.fence)
    return applyPiRpcSessionOption(
      session.connection,
      session.selected,
      input.key,
      input.value,
      { signal: input.signal },
      session.optionProof
    )
  }
  readOptions: NonNullable<StructuredAgentSessionAdapter['readOptions']> = async (input) =>
    this.session(input.sessionId, input.fence).readOptions()
  readCommands = (id: string) => this.sessions.get(id)?.startup.commands
  /** Pi's /name uses the owned running session; at-rest startup/teardown is not implemented. */
  renameProviderSession: NonNullable<StructuredAgentSessionAdapter['renameProviderSession']> =
    async ({ record, providerSessionId, name }) => {
      const session = this.sessions.get(record.sessionId)
      if (session?.connection.closed !== false) {
        return
      }
      if (session.openedLink?.handle.nativeId === providerSessionId) {
        await session.connection.request('set_session_name', { name }, { timeoutMs: 5_000 })
      }
    }
  holdsDispatch = (id: string): boolean => this.sessions.get(id)?.turns.holdsDispatch ?? false
  confirmIdle = (id: string) => this.sessions.get(id)?.dialogs.backgroundWork.confirmIdle()
  heldSends = (id: string): ReadonlySet<string> | undefined => this.sessions.get(id)?.heldSends
  // A released or closed session's start has no reader left for its ending.
  startupEnding = (id: string, generation: string) => this.endings.get(id, generation)
  retireStartup = (id: string, generation: string) => this.endings.retire(id, generation)
  holdsLiveProviderProcess(id: string, generation: string): boolean {
    const session = this.sessions.get(id)
    return session?.generation === generation && !session.connection.closed
  }

  closeSession(id: string): Promise<boolean> {
    this.endings.retire(id)
    return this.close(id, true)
  }
  private async close(id: string, requested: boolean): Promise<boolean> {
    const session = this.sessions.get(id)
    if (!session) {
      return true
    }
    const result = await session.close(requested)
    if (result.root !== 'exited' && !result.killDelivered) {
      return false
    }
    if (result.root !== 'exited' || result.tree !== 'exited') {
      throw new acquisition.AgentSessionAcquisitionRootExitObservedError(
        new Error('Pi writer stopped without descendant exit proof'),
        result.root === 'exited' ? 'exit-observed' : 'kill-delivered'
      )
    }
    return true
  }
  releaseAcquisition(input: { sessionId: string }): Promise<boolean> {
    return this.closeSession(input.sessionId)
  }
  hasOwnedAcquisition(sessionId: string): boolean {
    return this.sessions.has(sessionId)
  }
  forceCloseSession(id: string): Promise<boolean> {
    this.sessions.get(id)?.fail(new Error('Pi event sink failed'))
    return this.close(id, false)
  }
  disposeSession: NonNullable<StructuredAgentSessionAdapter['disposeSession']> = this.closeSession
  acknowledgeSessionRelease(id: string): void {
    const session = this.sessions.get(id)
    if (
      !session?.connection.closed ||
      (session.connection.rootVerdict !== 'exited' &&
        !session.connection.lastCloseResult?.killDelivered)
    ) {
      return
    }
    this.sessions.delete(id)
    const retirement = session.retire()
    this.retiring.add(retirement)
    void retirement.then(() => this.retiring.delete(retirement))
  }
  async closeAll(): Promise<void> {
    this.endings.clear()
    await Promise.all(
      [...this.sessions.keys()].map((id) =>
        stopAgentSessionProviderRoot(() => this.closeSession(id))
      )
    )
  }
  async drainObservedExits(): Promise<void> {
    await Promise.all([
      ...this.retiring,
      ...[...this.sessions.values()].map((session) => session.drainObservedExit())
    ])
  }
  private session(id: string, fence: number): PiRpcSession {
    const session = this.sessions.get(id)
    if (
      !session ||
      session.input.fence !== fence ||
      session.connection.closed ||
      !session.openedLink
    ) {
      throw new Error('Pi session is not live under this fence')
    }
    return session
  }
}
