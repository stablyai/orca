import type { DaemonPtySessions } from './daemon-pty-sessions'
import type { HistoryRecoveryContext } from './daemon-pty-adapter-options'
import type { CheckpointNeeds } from '../checkpointing/daemon-checkpoint-needs'
import { sleptScreenOf } from '../checkpointing/daemon-slept-screen-fold'
import { takeHistoryRecoveryFreeze } from '../checkpointing/daemon-history-recovery-freeze'
import {
  coldRestorePayloadFromInfo,
  ColdRestorePayloadCache,
  coldRestoreWithShellPosition,
  type ColdRestorePayload
} from '../../history/restoration/cold-restore-payload-cache'
import type { ColdRestoreInfo } from '../../history/restoration/terminal-history-cold-restore-info'
import { markMemorySeededForCheckpoint } from '../../history/seed-transfer/terminal-history-seed-segments'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { HistoryRecoveryFreeze } from '../../history/storage/terminal-history-recovery-quarantine'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'

type ColdRestoresParts = {
  historyManager: HistoryManager | null
  sessions: Pick<DaemonPtySessions, 'active'>
  needs: CheckpointNeeds
  markSessionDirty: (sessionId: string) => void
}

type SessionSize = { cwd: string; cols: number; rows: number }

/** Recovered screens kept until their panes have painted them. */
export class DaemonPtyColdRestores {
  private readonly asleepSessionIds = new Set<string>()
  private readonly cache = new ColdRestorePayloadCache(undefined, (sessionId) => {
    this.asleepSessionIds.delete(sessionId)
  })

  constructor(private readonly parts: ColdRestoresParts) {}

  /** The whole screen of a pane that is still asleep. */
  sleptScreen(sessionId: string): ColdRestorePayload | undefined {
    return this.asleepSessionIds.has(sessionId) ? this.cache.get(sessionId) : undefined
  }

  recoverForSpawn(
    sessionId: string,
    result: CreateOrAttachResult,
    historyRecovery: HistoryRecoveryContext,
    size: SessionSize
  ) {
    const cached = this.cache.resolveSpawn(
      sessionId,
      result,
      this.asleepSessionIds.delete(sessionId)
    )
    if (!cached) {
      return null
    }
    this.parts.sessions.active.add(sessionId)
    if (this.parts.historyManager && !historyRecovery.identityChanged) {
      const recoveryFreeze = takeHistoryRecoveryFreeze(historyRecovery, sessionId)
      if (
        cached.kind === 'cold' &&
        this.saveOnDamagedFiles(
          sessionId,
          result,
          historyRecovery,
          recoveryFreeze,
          cached.payload,
          size
        )
      ) {
        // Its first full save replaces the damaged files.
      } else if (historyRecovery.unreadableSessionId === sessionId) {
        this.parts.historyManager.suspendSession(sessionId, recoveryFreeze)
        const screen = cached.kind === 'cold' ? cached.payload : undefined
        this.saveOnceReadable(sessionId, result, historyRecovery, size, screen)
      } else {
        this.parts.historyManager.reopenSession(sessionId, recoveryFreeze)
        if (result.isNew) {
          // Commit the replacement's full screen before appending incremental output.
          this.parts.needs.full.add(sessionId)
          this.parts.needs.lastFullAt.delete(sessionId)
        }
      }
    }
    return cached
  }

  /** Saves a shell on its old screen (null: nothing readable); false when the shell or the files don't allow it. */
  saveOnDamagedFiles(
    sessionId: string,
    result: Pick<CreateOrAttachResult, 'historySeeded'>,
    historyRecovery: HistoryRecoveryContext,
    recoveryFreeze: HistoryRecoveryFreeze | undefined,
    screen: ColdRestorePayload | null,
    size: SessionSize
  ): boolean {
    const { historyManager, needs, markSessionDirty } = this.parts
    if (
      !historyManager ||
      historyRecovery.unreadableSessionId !== sessionId ||
      !historyRecovery.damaged ||
      !recoveryFreeze ||
      // A save without the old screen would replace the old text with new output only.
      result.historySeeded !== true
    ) {
      return false
    }
    historyManager.replaceDamagedSession(sessionId, recoveryFreeze, size)
    if (historyManager.hasWriter(sessionId)) {
      // An earlier app's take makes this save's take number too high: rows may repeat then, none get lost.
      needs.sleptScreens.set(sessionId, sleptScreenOf(screen ?? { ...size, scrollback: '' }))
      // Saved even if the shell stays silent: only the window still has the old screen.
      markMemorySeededForCheckpoint(sessionId, needs.full, needs.lastFullAt, markSessionDirty)
    }
    return true
  }

  /** An app that died before the first save left this shell unsaved on its damaged files. */
  saveRunningShell(
    sessionId: string,
    result: Pick<CreateOrAttachResult, 'historySeeded' | 'historySeedShellPosition'>,
    historyRecovery: HistoryRecoveryContext,
    old: ColdRestoreInfo | null,
    size: Omit<SessionSize, 'cwd'> & { cwd: string | undefined }
  ): void {
    const recoveryFreeze = takeHistoryRecoveryFreeze(historyRecovery, sessionId)
    const recovered = old && coldRestorePayloadFromInfo(old)
    const screen =
      recovered && coldRestoreWithShellPosition(recovered, result.historySeedShellPosition)
    if (
      !this.saveOnDamagedFiles(sessionId, result, historyRecovery, recoveryFreeze, screen, {
        ...size,
        cwd: old?.cwd ?? size.cwd ?? ''
      })
    ) {
      // The daemon retains seed failure across adapters; do not promote a fresh-only snapshot after restart.
      this.parts.historyManager?.suspendSession(sessionId, recoveryFreeze)
    }
  }

  /** Leaves old files alone that can be neither read nor set aside now; a later save adds to them. */
  saveOnceReadable(
    sessionId: string,
    result: Pick<CreateOrAttachResult, 'isNew' | 'historySeeded'>,
    historyRecovery: HistoryRecoveryContext,
    size: SessionSize,
    wholeScreen?: ColdRestorePayload
  ): void {
    const { historyManager, needs, markSessionDirty } = this.parts
    if (
      historyManager &&
      result.isNew &&
      historyRecovery.unreadableSessionId === sessionId &&
      !historyRecovery.damaged &&
      !historyManager.hasWriter(sessionId)
    ) {
      historyManager.suspendSession(sessionId)
      const seeded = result.historySeeded === true
      needs.heldFiles.set(sessionId, { ...size, seeded })
      if (seeded && wholeScreen) {
        needs.sleptScreens.set(sessionId, sleptScreenOf(wholeScreen))
      }
      markSessionDirty(sessionId)
    }
  }

  keep(sessionId: string, payload: ColdRestorePayload): void {
    this.cache.set(sessionId, payload)
  }

  /** The pane sleeps; its next spawn wakes from this payload. */
  keepForWake(sessionId: string, payload: ColdRestorePayload): void {
    this.cache.set(sessionId, payload)
    if (this.cache.has(sessionId)) {
      this.asleepSessionIds.add(sessionId)
    }
  }

  /** The session exited; a sleeping pane still needs its payload. */
  dropUnlessAsleep(sessionId: string): void {
    if (!this.asleepSessionIds.has(sessionId)) {
      this.cache.delete(sessionId)
    }
  }

  dropPayload(sessionId: string): void {
    this.cache.delete(sessionId)
  }

  forget(sessionId: string): void {
    this.cache.delete(sessionId)
    this.asleepSessionIds.delete(sessionId)
  }

  clearPayloads(): void {
    this.cache.clear()
  }
}
