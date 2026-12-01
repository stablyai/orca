import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { getHistorySessionDirName } from './history-paths'
import {
  closeTerminalHistorySessionAsync,
  evaluateTerminalHistoryWriterRegistration,
  markTerminalHistoryWritersEndedAsync,
  prepareOpenedTerminalHistorySessionDir,
  requireActiveTerminalHistoryRecoveryFreeze,
  runTerminalHistoryCheckpoint
} from './terminal-history-session-open'
import {
  fingerprintTerminalHistorySession,
  fingerprintTerminalHistorySessionAsync,
  hasTerminalHistoryRecoveryProtection,
  hasTerminalHistoryRecoveryProtectionAsync,
  quarantineTerminalHistorySession,
  type ActiveHistoryRecoveryFreeze,
  type HistoryRecoveryFreeze
} from './terminal-history-recovery-quarantine'
import { TerminalHistoryRecoveryFreezes } from './terminal-history-recovery-freezes'
import {
  removeTerminalHistorySessionTrees,
  schedulePendingSessionTreeRemovals
} from './terminal-history-session-tombstone'
import { TerminalHistorySessionWriter } from './terminal-history-session-writer'
import { tightenTerminalHistorySessionDirModeAsync } from './terminal-history-session-files'
import {
  readTerminalHistoryMetaFromDir,
  updateTerminalHistoryMeta,
  type SessionMeta
} from './terminal-history-metadata'
import type { PendingOutputRecord } from '../../protocol/daemon-rpc-contract'
import type { TerminalSnapshot } from '../../protocol/terminal-snapshot'
import { TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES } from './terminal-history-file-limits'
import { TerminalHistoryMutationTracker } from './terminal-history-mutation-tracker'
import type {
  HistoryCheckpointResult,
  HistoryManagerOptions,
  OpenSessionOptions
} from './terminal-history-manager-options'

export class HistoryManager {
  private writers = new Map<string, TerminalHistorySessionWriter>()
  private disabledSessions = new Set<string>()
  private mutations = new TerminalHistoryMutationTracker()
  private readonly recoveryFreezes: TerminalHistoryRecoveryFreezes
  private onWriteError?: (sessionId: string, error: Error) => void
  private checkpointMaxBytes: number
  /** The hosting daemon's reported model, which its live output (and so a rebuild) follows. */
  readonly hostingResizeModel: () => string | null | undefined

  constructor(
    private readonly basePath: string,
    opts?: HistoryManagerOptions
  ) {
    this.onWriteError = opts?.onWriteError
    this.checkpointMaxBytes = opts?.checkpointMaxBytes ?? TERMINAL_HISTORY_CHECKPOINT_MAX_BYTES
    this.hostingResizeModel = opts?.resizeModel ?? (() => null)
    this.recoveryFreezes = new TerminalHistoryRecoveryFreezes(basePath)
    // Resume reclamation left pending by a quit between tombstoning and deletion.
    schedulePendingSessionTreeRemovals(this.basePath)
  }

  async openSession(sessionId: string, opts: OpenSessionOptions): Promise<void> {
    let recoveryFreeze = opts.recoveryFreeze
    try {
      this.disabledSessions.delete(sessionId)
      const dir = this.sessionDir(sessionId)
      const writer = new TerminalHistorySessionWriter(dir, true, this.checkpointMaxBytes)
      recoveryFreeze ??= await this.freezeForRecovery(sessionId)
      const activeFreeze = this.requireRecoveryFreeze(sessionId, recoveryFreeze)
      const quarantine = () =>
        quarantineTerminalHistorySession(this.basePath, sessionId, activeFreeze.fingerprint ?? null)
      await prepareOpenedTerminalHistorySessionDir({
        basePath: this.basePath,
        sessionId,
        dir,
        opts,
        activeFreeze,
        hostingResizeModel: this.hostingResizeModel() ?? null,
        quarantine,
        releaseFreeze: () => {}
      })
      this.writers.set(sessionId, writer)
      this.recoveryFreezes.release(sessionId)
    } catch (err) {
      if (recoveryFreeze) {
        this.abandonRecoveryFreeze(recoveryFreeze)
      }
      this.handleWriteError(sessionId, err)
    }
  }

  async freezeForRecovery(sessionId: string): Promise<HistoryRecoveryFreeze> {
    if (this.recoveryFreezes.has(sessionId)) {
      throw new Error('terminal_history_recovery_already_frozen')
    }
    this.writers.delete(sessionId)
    const handle: HistoryRecoveryFreeze = { sessionId, token: randomUUID() }
    const activeFreeze: ActiveHistoryRecoveryFreeze = { handle }
    this.recoveryFreezes.hold(sessionId, activeFreeze)
    try {
      await this.mutations.wait(sessionId)
      activeFreeze.fingerprint = await fingerprintTerminalHistorySessionAsync(
        this.basePath,
        sessionId
      )
      return handle
    } catch (err) {
      if (this.recoveryFreezes.get(sessionId) === activeFreeze) {
        this.recoveryFreezes.release(sessionId)
      }
      throw err
    }
  }

  abandonRecoveryFreeze(freeze?: HistoryRecoveryFreeze): void {
    const activeFreeze = freeze ? this.recoveryFreezes.get(freeze.sessionId) : undefined
    if (activeFreeze && activeFreeze.handle === freeze) {
      this.recoveryFreezes.release(activeFreeze.handle.sessionId)
    }
  }

  // Warm reattach must preserve on-disk recovery until the next checkpoint.
  registerWriter(sessionId: string, recoveryFreeze?: HistoryRecoveryFreeze): void {
    if (this.writers.has(sessionId)) {
      return
    }
    this.completeWriterRegistration(
      sessionId,
      recoveryFreeze,
      hasTerminalHistoryRecoveryProtection(this.basePath, sessionId),
      () => fingerprintTerminalHistorySession(this.basePath, sessionId)
    )
  }

  async registerWriterAsync(
    sessionId: string,
    recoveryFreeze?: HistoryRecoveryFreeze
  ): Promise<void> {
    if (this.writers.has(sessionId)) {
      return
    }
    const isProtected = await hasTerminalHistoryRecoveryProtectionAsync(this.basePath, sessionId)
    const fp =
      !isProtected && recoveryFreeze
        ? await fingerprintTerminalHistorySessionAsync(this.basePath, sessionId)
        : undefined
    if (this.writers.has(sessionId)) {
      return
    }
    this.completeWriterRegistration(sessionId, recoveryFreeze, isProtected, () => fp)
  }

  private completeWriterRegistration(
    sessionId: string,
    recoveryFreeze: HistoryRecoveryFreeze | undefined,
    isProtected: boolean,
    readFingerprint: () => string | null | undefined
  ): void {
    if (
      evaluateTerminalHistoryWriterRegistration({
        sessionId,
        recoveryFreeze,
        isProtected,
        hasActiveFreeze: this.recoveryFreezes.has(sessionId),
        requireFreeze: (id, freeze) => this.requireRecoveryFreeze(id, freeze),
        readFingerprint,
        releaseFreeze: () => this.recoveryFreezes.release(sessionId),
        abandonFreeze: (freeze) => this.abandonRecoveryFreeze(freeze),
        disableSession: () => this.disabledSessions.add(sessionId),
        onWriteError: (err) => this.handleWriteError(sessionId, err)
      })
    ) {
      const dir = this.sessionDir(sessionId)
      this.writers.set(
        sessionId,
        new TerminalHistorySessionWriter(dir, false, this.checkpointMaxBytes)
      )
      // Track warm-attach permission tightening so freezeForRecovery waits before fingerprinting.
      void this.mutations.track(sessionId, tightenTerminalHistorySessionDirModeAsync(dir))
    }
  }

  reopenSession(sessionId: string, recoveryFreeze?: HistoryRecoveryFreeze): void {
    this.disabledSessions.delete(sessionId)
    this.registerWriter(sessionId, recoveryFreeze)
    const writer = this.writers.get(sessionId)
    if (!writer) {
      return
    }
    try {
      updateTerminalHistoryMeta(writer.dir, { endedAt: null, exitCode: null })
    } catch (err) {
      this.handleWriteError(sessionId, err)
    }
  }

  suspendSession(sessionId: string, recoveryFreeze?: HistoryRecoveryFreeze): void {
    this.writers.delete(sessionId)
    if (recoveryFreeze) {
      this.abandonRecoveryFreeze(recoveryFreeze)
    }
    this.disabledSessions.delete(sessionId)
  }

  /** At log capacity, return needs-checkpoint so the caller can checkpoint and reset the log. */
  appendIncrements(
    sessionId: string,
    seq: number,
    records: PendingOutputRecord[]
  ): Promise<'ok' | 'needs-checkpoint'> {
    const writer =
      !this.disabledSessions.has(sessionId) && records.length > 0
        ? this.writers.get(sessionId)
        : null
    if (!writer) {
      return Promise.resolve('ok')
    }
    return this.mutations.track(
      sessionId,
      writer.appendIncrements(seq, records).catch((err) => {
        this.handleWriteError(sessionId, err)
        return 'ok'
      })
    )
  }

  recordProbedCwd(sessionId: string, cwd: string): Promise<void> {
    const writer = !this.disabledSessions.has(sessionId) && cwd ? this.writers.get(sessionId) : null
    return writer
      ? this.mutations.track(
          sessionId,
          writer.recordProbedCwd(cwd).catch((err) => this.handleWriteError(sessionId, err))
        )
      : Promise.resolve()
  }

  checkpoint(
    sessionId: string,
    snapshot: TerminalSnapshot,
    opts?: { pendingOutputSeq?: number }
  ): Promise<HistoryCheckpointResult> {
    const writer = !this.disabledSessions.has(sessionId) ? this.writers.get(sessionId) : null
    if (!writer) {
      return this.mutations.track(
        sessionId,
        Promise.resolve<HistoryCheckpointResult>('unavailable')
      )
    }
    return this.mutations.track(
      sessionId,
      runTerminalHistoryCheckpoint({
        sessionId,
        writer,
        snapshot,
        opts,
        resizeModel: this.hostingResizeModel(),
        onRetryableError: this.onWriteError,
        onWriteError: (id, err) => this.handleWriteError(id, err)
      })
    )
  }

  async closeSession(sessionId: string, exitCode: number): Promise<void> {
    const writer = this.writers.get(sessionId)
    if (!writer) {
      return
    }
    this.writers.delete(sessionId)
    this.disabledSessions.delete(sessionId)
    await closeTerminalHistorySessionAsync({
      sessionId,
      dir: writer.dir,
      exitCode,
      waitMutations: () => this.mutations.wait(sessionId),
      onWriteError: (err) => this.handleWriteError(sessionId, err)
    })
  }

  async removeSession(sessionId: string): Promise<void> {
    this.writers.delete(sessionId)
    this.disabledSessions.delete(sessionId)
    this.recoveryFreezes.release(sessionId)
    await this.mutations.wait(sessionId)
    // Tombstone first so worktree deletion need not await reclamation of large history trees.
    await removeTerminalHistorySessionTrees(this.basePath, sessionId)
  }

  isSessionDisabled = (sessionId: string): boolean => this.disabledSessions.has(sessionId)
  disabledSessionCount = (): number => this.disabledSessions.size
  hasWriter = (sessionId: string): boolean => this.writers.has(sessionId)
  hasHistory = (sessionId: string): boolean =>
    existsSync(join(this.sessionDir(sessionId), 'meta.json'))
  readMeta = (sessionId: string): SessionMeta | null =>
    readTerminalHistoryMetaFromDir(this.sessionDir(sessionId))

  async dispose(): Promise<void> {
    const openWriters = [...this.writers.entries()]
    this.writers.clear()
    this.recoveryFreezes.releaseAll()
    await Promise.all(openWriters.map(([sessionId]) => this.mutations.wait(sessionId)))
    await markTerminalHistoryWritersEndedAsync(openWriters, (id) => this.disabledSessions.add(id))
  }

  private handleWriteError(sessionId: string, err: unknown): void {
    this.disabledSessions.add(sessionId)
    this.onWriteError?.(sessionId, err as Error)
  }

  private sessionDir = (sessionId: string): string =>
    join(this.basePath, getHistorySessionDirName(sessionId))

  private requireRecoveryFreeze = (
    sessionId: string,
    recoveryFreeze: HistoryRecoveryFreeze
  ): ActiveHistoryRecoveryFreeze =>
    requireActiveTerminalHistoryRecoveryFreeze(
      sessionId,
      recoveryFreeze,
      this.recoveryFreezes.get(sessionId)
    )
}
