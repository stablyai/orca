import { createTerminalHostCodexHandover } from './terminal-host-codex-handover'
import type { DaemonLaunchNoteChange } from '../protocol/daemon-launch-note-protocol'
import { terminalSessionExitCode } from './terminal-host-returned-process'
import { runTerminalCreation, type PendingTerminalCreation } from './terminal-creation-work'
import { beginTerminalHostFencedTermination } from './terminal-host-fenced-termination'
import type { PtyFencedTerminationRequest } from '../../../shared/terminal/pty/lifecycle/pty-fenced-termination'
import type { Session } from '../sessions/session'
import type { PtyProcessInspectionOptions } from '../../providers/pty/process-inspection'
import type { SessionInfo } from '../protocol/daemon-session-info'
import type { TakePendingOutputResult } from '../protocol/daemon-rpc-contract'
import type { TerminalSnapshot, TerminalSnapshotReadOptions } from '../protocol/terminal-snapshot'
import type { CreateOrAttachResult } from './terminal-host-create-contract'
import type { TerminalHostOptions } from './terminal-host-options'
import { recordTerminalHostSessionExit } from './terminal-host-session-exit'
import { disposeTerminalHostSessions, killLiveSessionGroupsSync } from './terminal-host-disposal'
import {
  getAliveTerminalHostSession,
  assertTerminalHostCreateAllowed
} from './terminal-host-session-access'
import { writeSessionInput } from '../sessions/session-input-path'
import { TerminalSessionTeardown } from './terminal-session-teardown'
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
import { randomUUID } from 'node:crypto'
import type { TerminalHostProcessInspection } from './terminal-host-process-inspection'
import { inspectTerminalHostSession } from './terminal-host-session-inspection'
import { createForegroundExitWatches } from './foreground-agent-identity-check'

import {
  confirmTerminalHostForegroundProcess,
  confirmTerminalHostShellForeground,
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
  private disposePromise: Promise<void> | null = null
  private readonly agentSessionOwners = new ClaimedAgentPtyOwnerRegistry()
  private readonly agentSessionGenerations = new TerminalHostAgentSessionGenerations()
  private readonly authorityGeneration = randomUUID()
  private observationEpoch = 0
  private readonly foregroundExitWatches: ForegroundExitWatches
  private readonly retiredIncarnations = new Map<
    string,
    { incarnationId: string; code: number; expiresAt: number }
  >()

  readonly handoverIdleCodex = createTerminalHostCodexHandover({
    sessions: this.sessions,
    pendingCreations: this.pendingCreations,
    owners: this.agentSessionOwners,
    inspect: (id, incarnation) => this.inspectProcess(id, { expectedIncarnationId: incarnation }),
    generations: this.agentSessionGenerations
  })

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
    assertTerminalHostCreateAllowed(opts, this.creationFenced, this.sessions.get(opts.sessionId))
  }

  write(sessionId: string, data: string): void {
    writeSessionInput(getAliveTerminalHostSession(this.sessions, sessionId), data)
  }

  closeStartupQueryAuthority(sessionId: string): number {
    return getAliveTerminalHostSession(this.sessions, sessionId).closeStartupQueryAuthority()
  }

  resize(sessionId: string, cols: number, rows: number): void {
    getAliveTerminalHostSession(this.sessions, sessionId).resize(cols, rows)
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

  kill(sessionId: string, opts: { immediate?: boolean } = {}): Promise<void> {
    return this.sessionTeardown.kill(sessionId, opts.immediate === true, () =>
      this.killedTombstones.record(sessionId)
    )
  }

  beginFencedTermination(request: PtyFencedTerminationRequest) {
    return beginTerminalHostFencedTermination(request, {
      sessions: this.sessions,
      pendingCreations: this.pendingCreations,
      owners: this.agentSessionOwners,
      kill: (id, options) => this.kill(id, options)
    })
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

  signal(sessionId: string, sig: string): void {
    getAliveTerminalHostSession(this.sessions, sessionId).signal(sig)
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
    if (!session || !session.isAlive) {
      return null
    }
    return session.getForegroundProcess()
  }

  inspectProcess(
    sessionId: string,
    options?: PtyProcessInspectionOptions
  ): Promise<TerminalHostProcessInspection> {
    return inspectTerminalHostSession(
      this.sessions,
      this.retiredIncarnations,
      sessionId,
      options,
      this.authorityGeneration,
      () => ++this.observationEpoch,
      this.foregroundExitWatches
    )
  }

  async confirmForegroundProcess(sessionId: string): Promise<string | null> {
    return confirmTerminalHostForegroundProcess(this.sessions.get(sessionId), () =>
      this.sessions.get(sessionId)
    )
  }

  async confirmShellForeground(sessionId: string): Promise<boolean> {
    return confirmTerminalHostShellForeground(this.sessions.get(sessionId), () =>
      this.sessions.get(sessionId)
    )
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

  // Seed scan-authority handoff with the incomplete escape at the current stream position.
  getPartialEscapeTailAnsi(sessionId: string): string {
    return getTerminalHostPartialEscapeTail(this.sessions.get(sessionId))
  }

  // Let the renderer detect dropped or coerced resizes from the applied dimensions.
  getAppliedSize(sessionId: string): { cols: number; rows: number } | null {
    return getTerminalHostAppliedSize(this.sessions.get(sessionId))
  }

  takePendingOutput(
    sessionId: string,
    includeSnapshot: boolean,
    opts: { teardownSnapshot?: boolean } = {}
  ): TakePendingOutputResult | null {
    return takeTerminalHostPendingOutput(this.sessions.get(sessionId), includeSnapshot, opts)
  }

  isKilled = (sessionId: string): boolean => this.killedTombstones.has(sessionId)

  listSessions = (): SessionInfo[] =>
    listLiveTerminalHostSessions(this.sessions, this.agentSessionOwners)

  hasLiveSessions = (): boolean => hasLiveTerminalHostSessions(this.sessions)

  /** Last resort when shutdown overruns its deadline: an async group sweep may not have signalled yet. */
  killLiveSessionGroupsSync(): void {
    killLiveSessionGroupsSync(this.sessions.values())
  }

  dispose(): Promise<void> {
    this.creationFenced = true
    this.foregroundExitWatches.dispose()
    if (this.disposePromise) {
      return this.disposePromise
    }
    const disposePromise = disposeTerminalHostSessions({
      pendingCreations: this.pendingCreations,
      sessionTeardown: this.sessionTeardown,
      sessions: this.sessions,
      onFinalCheckpoint: this.onFinalCheckpoint,
      killedTombstones: this.killedTombstones
    })
    this.disposePromise = disposePromise
    void disposePromise.catch(() => {
      // Keep failed native owners retryable on the next shutdown request.
      if (this.disposePromise === disposePromise) {
        this.disposePromise = null
      }
    })
    return disposePromise
  }
}
