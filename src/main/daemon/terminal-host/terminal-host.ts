import type { InputReply, NumberedInput } from '#shared/terminal/input/numbered-input'
import type { PtyCellSize } from '../../../shared/terminal/pty/pty-cell-size'
import type { DaemonLaunchNoteChange } from '../protocol/daemon-launch-note-protocol'
import type { TerminalHostHandoverAccess } from './terminal-host-handover'
import { terminalSessionExitCode } from './terminal-host-returned-process'
import { runTerminalCreation, type PendingTerminalCreation } from './terminal-creation-work'
import type { Session } from '../sessions/session'
import type { SessionInfo } from '../protocol/daemon-session-info'
import type { TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot, TerminalSnapshotReadOptions } from '../protocol/terminal-snapshot'
import type { CreateOrAttachResult } from './terminal-host-create-contract'
import type { TerminalHostOptions } from './terminal-host-options'
import { recordTerminalHostSessionExit } from './terminal-host-session-exit'
import {
  createRetryableTerminalHostDisposal,
  killLiveSessionGroupsSync
} from './terminal-host-disposal'
import { getAliveTerminalHostSession } from './terminal-host-session-access'
import { writeNumberedSessionInput, writeSessionInput } from '../sessions/session-input-path'
import { TerminalSessionTeardown, type TerminalKillOptions } from './terminal-session-teardown'
import { ClaimedAgentPtyOwnerRegistry } from '../../../shared/agent-session/lifecycle/leases/claimed-agent-pty-owner'
import {
  createOrAttachClaimedAgentSession,
  type InternalCreateOrAttachOptions
} from './terminal-host-agent-session-claim'

import { TerminalHostAgentSessionGenerations } from './terminal-host-agent-session-generations'
import { resolveTerminalHostSessionCwd } from './terminal-host-session-cwd'
import { TerminalHostTombstones } from './terminal-host-tombstones'
import {
  listLiveTerminalHostSessions,
  hasLiveTerminalHostSessions
} from './terminal-host-session-listing'
import { createOrAttachTerminalSession } from './terminal-host-session-create'
import { TerminalAttachCanceledError } from '../protocol/daemon-errors'
import { randomUUID } from 'node:crypto'
import type {
  TerminalHostProcessInspection,
  TerminalHostProcessInspectionOptions
} from './terminal-host-process-inspection'
import { inspectTerminalHostSession } from './terminal-host-session-inspection'
import { createForegroundExitWatches } from './foreground-agent-identity-check'

import {
  confirmTerminalHostForegroundProcess,
  confirmTerminalHostShell,
  getSettledTerminalHostSnapshot,
  getTerminalHostAppliedSize,
  getTerminalHostPartialEscapeTail,
  getTerminalHostSnapshot,
  takeTerminalHostPendingOutput
} from './terminal-host-session-inspection-operations'

import type { ForegroundExitWatches } from '../../pty/process-retirement/foreground-exit-watches'
import type { StreamStallHandler } from '../sessions/session-producer-pause'
import {
  pauseSessionProducer,
  resumeSessionProducer,
  sessionIncarnation
} from './terminal-host-producer-flow'

const DEFAULT_MAX_TOMBSTONES = 1000

export class TerminalHost {
  private sessions = new Map<string, Session>()
  // Serializes creates for one id across async spawn validation.
  private pendingCreations = new Map<string, PendingTerminalCreation>()
  private sessionTeardown = new TerminalSessionTeardown(this.sessions)
  private killedTombstones: TerminalHostTombstones
  private readonly spawnOptions: Pick<TerminalHostOptions, 'spawnSubprocess' | 'spawnGate'>
  private onSessionReaped: TerminalHostOptions['onSessionReaped']
  private reportReadinessEvent: TerminalHostOptions['reportReadinessEvent']
  private onFinalCheckpoint: TerminalHostOptions['onFinalCheckpoint']
  private creationFenced = false
  private readonly disposeSessions = createRetryableTerminalHostDisposal(() => ({
    pendingCreations: this.pendingCreations,
    sessionTeardown: this.sessionTeardown,
    sessions: this.sessions,
    onFinalCheckpoint: this.onFinalCheckpoint,
    killedTombstones: this.killedTombstones
  }))
  private readonly agentSessionOwners = new ClaimedAgentPtyOwnerRegistry()
  /** What a fenced end checks before it inspects processes or signals the terminal. */
  readonly fencedTerminationState = {
    sessions: this.sessions,
    pendingCreations: this.pendingCreations,
    owners: this.agentSessionOwners,
    kill: (id: string, options: TerminalKillOptions) => this.kill(id, options)
  }
  private readonly agentSessionGenerations = new TerminalHostAgentSessionGenerations()
  private readonly authorityGeneration = randomUUID()
  private observationEpoch = 0
  private readonly foregroundExitWatches: ForegroundExitWatches
  private readonly retiredIncarnations = new Map<
    string,
    { incarnationId: string; code: number; expiresAt: number }
  >()

  constructor(opts: TerminalHostOptions) {
    this.spawnOptions = opts
    this.onSessionReaped = opts.onSessionReaped
    this.reportReadinessEvent = opts.reportReadinessEvent
    this.onFinalCheckpoint = opts.onFinalCheckpoint
    this.foregroundExitWatches = createForegroundExitWatches(opts.onSessionForegroundChange)
    this.killedTombstones = new TerminalHostTombstones(opts.maxTombstones ?? DEFAULT_MAX_TOMBSTONES)
  }

  createOrAttach(opts: InternalCreateOrAttachOptions): Promise<CreateOrAttachResult> {
    return runTerminalCreation(
      opts,
      this.sessions,
      this.pendingCreations,
      (options) => this.assertCreateOrAttachAllowed(options),
      (opts, creation) =>
        createOrAttachClaimedAgentSession({
          options: opts,
          owners: this.agentSessionOwners,
          isLive: (owner) => {
            const session = this.sessions.get(owner.ptyId)
            const live = this.agentSessionGenerations.isCurrent(
              owner,
              Boolean(session?.isAlive && !session.isTerminating)
            )
            if (live && session) {
              creation.owner(session.physicalCompletion, terminalSessionExitCode(session))
            }
            return live
          },
          createOrAttach: async (options) => {
            this.assertCreateOrAttachAllowed(options)
            if (options.agentSessionGeneration && this.sessions.get(options.sessionId)?.isAlive) {
              throw new Error('agent_session_claim_unavailable')
            }
            return await createOrAttachTerminalSession(options, {
              sessions: this.sessions,
              assertCreateAllowed: () => this.assertCreateOrAttachAllowed(options),
              sessionTeardown: this.sessionTeardown,
              killedTombstones: this.killedTombstones,
              spawnSubprocess: this.spawnOptions.spawnSubprocess,
              spawnGate: this.spawnOptions.spawnGate,
              onDeadSessionRemoved: (sessionId) => this.agentSessionGenerations.forget(sessionId),
              onSessionCreated: (sessionId, generation, isAlive) =>
                this.agentSessionGenerations.remember(sessionId, generation, isAlive),
              ...(this.reportReadinessEvent
                ? { reportReadinessEvent: this.reportReadinessEvent }
                : {}),
              onSessionExit: this.handleSessionExit.bind(this)
            })
          }
        })
    )
  }

  private handleSessionExit(sessionId: string, generation: string | undefined): void {
    recordTerminalHostSessionExit(
      sessionId,
      this.sessions.get(sessionId),
      this.retiredIncarnations,
      this.reportReadinessEvent
    )
    this.agentSessionOwners.release(sessionId, generation)
    this.agentSessionGenerations.forget(sessionId, generation)
    this.reapSession(sessionId)
  }

  private assertCreateOrAttachAllowed(opts: InternalCreateOrAttachOptions): void {
    if (this.creationFenced) {
      throw new Error('Terminal host is shutting down')
    }
    if (opts.isCanceled?.()) {
      throw new TerminalAttachCanceledError(opts.sessionId)
    }
  }

  write(sessionId: string, data: string, claimFocus?: boolean): void | Promise<void> {
    if (claimFocus && !data) {
      return getAliveTerminalHostSession(this.sessions, sessionId).prepareInput()
    }
    writeSessionInput(getAliveTerminalHostSession(this.sessions, sessionId), data)
  }

  writeNumbered(
    sessionId: string,
    data: string,
    frame: NumberedInput,
    reply: InputReply
  ): boolean | undefined {
    const session = this.sessions.get(sessionId)
    return session?.isAlive ? writeNumberedSessionInput(session, data, frame, reply) : undefined
  }

  closeStartupQueryAuthority(sessionId: string): number {
    return getAliveTerminalHostSession(this.sessions, sessionId).closeStartupQueryAuthority()
  }

  resize(sessionId: string, cols: number, rows: number, cell?: PtyCellSize): void {
    getAliveTerminalHostSession(this.sessions, sessionId).resize(cols, rows, cell)
  }

  pauseProducer(sessionId: string, source?: 'stream', onStreamStall?: StreamStallHandler) {
    return pauseSessionProducer(this.sessions, sessionId, source, onStreamStall)
  }

  sessionIncarnation(sessionId: string): string | undefined {
    return sessionIncarnation(this.sessions, sessionId)
  }

  resumeProducer(sessionId: string, source?: 'stream'): void {
    resumeSessionProducer(this.sessions, sessionId, source)
  }

  kill(sessionId: string, opts: TerminalKillOptions = {}): Promise<void> {
    return this.sessionTeardown.kill(sessionId, opts, this.killedTombstones)
  }

  // Reap the emulator so dead sessions do not retain scrollback for the daemon’s lifetime.
  private reapSession(sessionId: string): void {
    const session = this.sessions.get(sessionId)
    if (!session || session.isAlive) {
      return
    }
    session.dispose()
    this.sessions.delete(sessionId)
    this.foregroundExitWatches.forget(sessionId)
    this.onSessionReaped?.(sessionId)
  }

  signal(sessionId: string, sig: string): Promise<boolean | null> {
    return getAliveTerminalHostSession(this.sessions, sessionId).signal(sig)
  }

  detach(sessionId: string, token: symbol): void {
    this.detachClients([{ sessionId, token }])
  }

  detachClients(attachments: readonly { sessionId: string; token: symbol }[]): void {
    for (const { sessionId, token } of attachments) {
      this.sessions.get(sessionId)?.detachClient(token)
    }
  }

  // An exited session has no program left to tell.
  reportFocusLost(sessionId: string): void {
    this.sessions.get(sessionId)?.reportFocusLost()
  }

  requestRepaint(sessionId: string): void {
    this.sessions.get(sessionId)?.requestRepaint()
  }

  async getCwd(sessionId: string): Promise<string | null> {
    return await resolveTerminalHostSessionCwd(
      getAliveTerminalHostSession(this.sessions, sessionId)
    )
  }

  // A vanished pane has no agent icon to display.
  getForegroundProcess(sessionId: string): string | null {
    const session = this.sessions.get(sessionId)
    return session?.isAlive ? session.getForegroundProcess() : null
  }

  inspectProcess(
    sessionId: string,
    options?: TerminalHostProcessInspectionOptions
  ): Promise<TerminalHostProcessInspection> {
    return inspectTerminalHostSession(sessionId, options, {
      sessions: this.sessions,
      retired: this.retiredIncarnations,
      authorityGeneration: this.authorityGeneration,
      nextObservationEpoch: () => ++this.observationEpoch,
      foregroundExitWatches: this.foregroundExitWatches,
      owners: this.agentSessionOwners
    })
  }

  async confirmForegroundProcess(sessionId: string): Promise<string | null> {
    return confirmTerminalHostForegroundProcess(this.sessions.get(sessionId), () =>
      this.sessions.get(sessionId)
    )
  }

  async confirmShellForeground(sessionId: string): Promise<boolean> {
    return confirmTerminalHostShell(this.sessions, sessionId, 'confirmShellForeground')
  }

  async confirmMouseTrackingStale(sessionId: string): Promise<boolean> {
    return confirmTerminalHostShell(this.sessions, sessionId, 'confirmMouseTrackingStale')
  }

  setLaunchNote(sessionId: string, change: DaemonLaunchNoteChange): void {
    this.sessions.get(sessionId)?.launchNote.change(change)
  }

  clearScrollback(sessionId: string): void {
    getAliveTerminalHostSession(this.sessions, sessionId).clearScrollback()
  }

  resetInputModes(sessionId: string): void {
    getAliveTerminalHostSession(this.sessions, sessionId).resetInputModes()
  }

  // Checkpoint reads tolerate sessions that have just exited.
  getSnapshot(sessionId: string, opts: { scrollbackRows?: number } = {}): TerminalSnapshot | null {
    return getTerminalHostSnapshot(this.sessions.get(sessionId), opts)
  }

  async getSettledSnapshot(sessionId: string, opts: TerminalSnapshotReadOptions = {}) {
    return getSettledTerminalHostSnapshot(this.sessions.get(sessionId), opts)
  }

  getImages = (sessionId: string, paintedSeq?: number) => {
    const session = this.sessions.get(sessionId)
    return session?.isAlive ? session.getImages(paintedSeq) : []
  }

  // Report applied dimensions so the renderer can detect dropped or coerced resizes.
  getAppliedSize = (sessionId: string) => getTerminalHostAppliedSize(this.sessions.get(sessionId))
  getPartialEscapeTailAnsi = (sessionId: string) =>
    getTerminalHostPartialEscapeTail(this.sessions.get(sessionId))

  takePendingOutput(
    sessionId: string,
    includeSnapshot: boolean,
    opts: { teardownSnapshot?: boolean; overflowTail?: boolean } = {}
  ): TakePendingOutputResult | null {
    return takeTerminalHostPendingOutput(this.sessions.get(sessionId), includeSnapshot, opts)
  }

  isKilled = (sessionId: string): boolean => this.killedTombstones.has(sessionId)
  listSessions = (sessionIds?: readonly string[]): SessionInfo[] =>
    listLiveTerminalHostSessions(this.sessions, this.agentSessionOwners, sessionIds)
  hasLiveSessions = (): boolean => hasLiveTerminalHostSessions(this.sessions)

  /** Last resort when shutdown overruns its deadline: an async group sweep may not have signalled yet. */
  killLiveSessionGroupsSync(): void {
    killLiveSessionGroupsSync(this.sessions.values())
  }

  getHandoverAccess(): TerminalHostHandoverAccess {
    return {
      sessions: this.sessions,
      pendingCreations: this.pendingCreations,
      getKilledTombstoneIds: () => this.killedTombstones.list(),
      addKilledTombstone: (id) => this.killedTombstones.record(id),
      isAutomaticSession: (id) => this.spawnOptions.spawnGate?.isLiveAutomatic(id) === true,
      onAdoptedSessionsAdded: (adopted) => this.spawnOptions.spawnGate?.adoptLiveSessions(adopted),
      onAdoptedSessionExit: (id) => {
        this.spawnOptions.spawnGate?.onSessionExit(id)
        this.handleSessionExit(id, undefined)
      },
      reportReadinessEvent: this.reportReadinessEvent
    }
  }

  dispose(): Promise<void> {
    this.creationFenced = true
    this.foregroundExitWatches.dispose()
    return this.disposeSessions()
  }
}
