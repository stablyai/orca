import { stopAgentSessionProviderRoot } from '../../native-chat/agent-session-wire/termination/structured-agent-session-provider-exit-proof'
import { randomUUID } from 'node:crypto'
import { BoundedMap } from '#shared/collections/bounded-map'
import * as provider from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import * as acquisition from '../../native-chat/agent-session-wire/acquisition/structured-agent-session-acquisition-errors'
import type {
  AgentSessionAcquisition,
  StructuredAgentSessionAcquireInput,
  StructuredAgentSessionAdapter
} from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { StructuredAgentSessionAtRestCommands } from '../../native-chat/agent-session-wire/options/structured-agent-session-at-rest-commands'
import { ProviderAcquisitionStarts } from '../../provider-process/provider-acquisition-starts'
import { closePiRpcSession, piStartExitError } from './rpc-exit-classification'
import { compactPiRpcSession } from './rpc-compaction'
import type { PiRpcResolvedLaunch } from './launch/rpc-launch-resolution'
import { PiRpcSession, type PiRpcSessionDeps, type PiRpcConnection } from './rpc-session'
import { dispatchPiRpcMessage } from './rpc-message-dispatch'
import { piExitedBeforeDispatch } from './prompts/rpc-prompt-delivery'
import { piAcquireFailure } from './rpc-startup-outcome'
import * as piStart from './rpc-startup-open'
import { AgentSessionStartEndings } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import { applyPiRpcSessionOption } from './options/rpc-options'
import { supportsSupervisedProviderChildLocation } from '../../provider-process/supervised-provider-child-location'
import { createPiAtRestHistory } from './history/rpc-at-rest-history'
import * as piHistory from './history/rpc-history-capture'
import * as piRelay from './relay/pi-relay-launch'
import { piSessionKeptOutgrown, piSessionRelayOpenWork } from './relay/pi-relay-reattach'

export type PiRpcSessionAdapterDeps = PiRpcSessionDeps & {
  resolveLaunch: (input: {
    [K in 'identity' | 'spawnToken']: StructuredAgentSessionAcquireInput[K]
  }) => Promise<PiRpcResolvedLaunch>
  readProcessStartTime?: (pid: number) => Promise<number | null>
  managedExtensionsEnabled?: () => boolean
  atRestCommands?: StructuredAgentSessionAtRestCommands
}

import { privatePredictionCapability } from '../../native-chat/prompt-suggestions/session-prediction'
export class PiRpcSessionAdapter implements StructuredAgentSessionAdapter {
  private readonly atRestHistory = createPiAtRestHistory()
  reconcileAtRestHistory = this.atRestHistory.reconcile
  forgetAtRestHistory = this.atRestHistory.forget
  private readonly sessions = new Map<string, PiRpcSession>()
  private readonly acquiring = new Set<string>()
  private readonly starts = new ProviderAcquisitionStarts<PiRpcConnection>()
  private readonly retiring = new Set<Promise<void>>()
  private readonly retiringHistory = new Set<Promise<void>>()
  private readonly endings = new AgentSessionStartEndings()
  private readonly ended = new BoundedMap<string, string>({ maxEntries: 512 })
  readonly atRestCommands: PiRpcSessionAdapterDeps['atRestCommands']
  constructor(private readonly deps: PiRpcSessionAdapterDeps) {
    this.atRestCommands = deps.atRestCommands
  }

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
    this.atRestHistory.forget(id)
    this.acquiring.add(id)
    const attempt = this.starts.begin(input.signal)
    let session: PiRpcSession | undefined
    let relayed: piRelay.PiRelayedProcess | null = null
    let releaseAdmission: (() => void) | undefined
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
      const { launch, spec, fresh } = await piStart.resolvePiStartLaunch(
        this.deps,
        input,
        attempt.signal
      )
      if (attempt.signal.aborted) {
        throw new provider.AgentSessionPreSpawnError(new Error('Pi closed while starting'))
      }
      ;({ relayed, releaseAdmission } = await piRelay.preparePiRelayOrAdmit(
        this.deps,
        input,
        launch,
        spec,
        attempt.signal
      ))
      const generation = randomUUID()
      session = new PiRpcSession(
        input,
        generation,
        spec,
        this.deps,
        launch,
        fresh,
        relayed ?? undefined,
        () => this.sessions.get(id)?.generation === generation
      )
      this.sessions.set(id, session)
      void (session.endedBeforeAcquire ? this.ended.set(id, generation) : this.ended.delete(id))
      piStart.watchPiStartExit(session, input, this.endings)
      this.starts.track(attempt, session.connection)
      if (releaseAdmission) {
        void Promise.resolve(session.connection.spawned).then(releaseAdmission, releaseAdmission)
        releaseAdmission = undefined
      }
      const process = await piStart.capturePiProcessIdentity(
        session,
        input,
        piRelay.keptPiStartTime(relayed, this.deps.readProcessStartTime)
      )
      if (session.connection.closed || attempt.signal.aborted) {
        const ending = attempt.signal.aborted ? undefined : this.endings.get(id, session.generation)
        throw ending ?? new Error('Pi exited while starting')
      }
      return {
        process,
        acquisitionGeneration: session.generation,
        launchAccount: { kind: 'untracked' }
      }
    } catch (error) {
      if (!session) {
        await piRelay.releaseUnusedPiRelay(relayed)
        throw error instanceof provider.AgentSessionPreSpawnError ||
          error instanceof acquisition.AgentSessionAcquisitionExitUnprovenError
          ? error
          : new provider.AgentSessionPreSpawnError(error)
      }
      this.endings.retire(id, session.generation)
      this.ended.delete(id)
      const result = await session.close(false).catch(() => null)
      const exited = piStartExitError(error, session.connection, result)
      if (exited) {
        throw piAcquireFailure(exited)
      }
      this.starts.retainFailed(id, session.connection)
      throw new acquisition.AgentSessionAcquisitionExitUnprovenError(error)
    } finally {
      releaseAdmission?.()
      this.starts.end(attempt)
      this.acquiring.delete(id)
    }
  }

  open: NonNullable<StructuredAgentSessionAdapter['open']> = (input) =>
    piStart.openPiStart(this.sessions, this.endings, input)

  dispatch: StructuredAgentSessionAdapter['dispatch'] = async (input) => {
    if (this.sessions.get(input.sessionId)?.rootExited) {
      return piExitedBeforeDispatch()
    }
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
    // Pi may still refuse the abort below and keep the turn running, so the dialogs stay aborted.
    session.dialogs.cancelAll()
    await session.connection.request('abort', {}, { timeoutMs: 2_000 })
    return { cancelled: true, ...(turnId ? { turnId } : {}) }
  }
  awaitStoppedRequestEnd: NonNullable<StructuredAgentSessionAdapter['awaitStoppedRequestEnd']> = (
    id,
    at
  ) => piStart.awaitPiStoppedRequestEnd(this.sessions.get(id), id, at, this.deps.logger)
  routePromptCancel = (): { kind: 'dismiss' } => ({ kind: 'dismiss' })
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
      {
        signal: input.signal,
        modelApplied: (model) => session.turns.usage.modelInForce(model)
      },
      session.optionProof
    )
  }
  readOptions: NonNullable<StructuredAgentSessionAdapter['readOptions']> = async (input) =>
    this.session(input.sessionId, input.fence).readOptions()
  predictionCapability: NonNullable<StructuredAgentSessionAdapter['predictionCapability']> = async (
    source
  ) => {
    const s = this.sessions.get(source.sessionId)
    if (!source.allowSession || !s?.predictionDirectory || s.input.fence !== source.fence) {
      return null
    }
    const session = s.predictionSessionId
    if (!session) {
      return { kind: 'blocked' }
    }
    const current = () =>
      this.sessions.get(source.sessionId) === s &&
      s.predictionSessionId === session &&
      !s.failure &&
      !s.requestedClose &&
      !s.rootExited &&
      !s.connection.closed &&
      !s.turns.holdsDispatch &&
      s.heldSends.size === 0
    return privatePredictionCapability(s.predictionDirectory, current, source, session)
  }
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
  relayOpenWork: NonNullable<StructuredAgentSessionAdapter['relayOpenWork']> = (id, working) =>
    piSessionRelayOpenWork(this.sessions.get(id), working)
  keptLaunchOutgrown: NonNullable<StructuredAgentSessionAdapter['keptLaunchOutgrown']> = (
    id,
    outdated,
    owes
  ) => piSessionKeptOutgrown(this.sessions.get(id), outdated, owes)
  endedBeforeAcquire = (id: string, generation: string): boolean =>
    this.ended.get(id) === generation
  heldSends = (id: string): ReadonlySet<string> | undefined => this.sessions.get(id)?.heldSends
  startupEnding = (id: string, generation: string) => this.endings.get(id, generation)
  retireStartup = (id: string, generation: string) => this.endings.retire(id, generation)
  holdsLiveProviderProcess = (id: string, generation: string): boolean => {
    const s = this.sessions.get(id)
    return (
      s?.generation === generation && !s.endedBeforeAcquire && !s.rootExited && !s.connection.closed
    )
  }
  closeSession: NonNullable<StructuredAgentSessionAdapter['closeSession']> = (
    id,
    observeClose,
    options
  ) => {
    this.endings.retire(id)
    const session = this.sessions.get(id)
    const closing = closePiRpcSession(session, true, observeClose)
    if (!options?.forMove || !session) {
      return closing
    }
    // For an existing session closePiRpcSession succeeds only when both verdicts are exited.
    return closing.then((closed) => {
      if (closed) {
        observeClose?.({ root: 'exited', workload: 'exited' })
      }
      return closed
    })
  }
  releaseAcquisition = (input: { sessionId: string }): Promise<boolean> =>
    this.closeSession(input.sessionId)
  hasOwnedAcquisition = (sessionId: string): boolean => this.sessions.has(sessionId)
  forceCloseSession: NonNullable<StructuredAgentSessionAdapter['forceCloseSession']> = (
    id,
    observeClose
  ) => {
    this.sessions.get(id)?.fail(new Error('Pi event sink failed'))
    return closePiRpcSession(this.sessions.get(id), false, observeClose)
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
    piHistory.trackPiRetiredHistoryDrain(this.retiringHistory, retirement, session.history)
  }
  async closeAll(): Promise<void> {
    this.atRestHistory.clear()
    this.endings.clear()
    this.ended.clear()
    await Promise.all([
      this.atRestCommands?.closeAll?.(),
      ...[...this.sessions.keys()].map((id) =>
        stopAgentSessionProviderRoot(() => this.closeSession(id))
      )
    ])
  }
  drainObservedExits = (): Promise<void> =>
    piHistory.drainPiObservedExits(this.retiring, this.sessions)
  drainPendingWrites = (): Promise<void> =>
    piHistory.drainPiPendingWrites(this.retiringHistory, this.sessions)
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
