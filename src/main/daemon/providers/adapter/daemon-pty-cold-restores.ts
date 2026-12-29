import type { DaemonPtySessions } from './daemon-pty-sessions'
import type { HistoryRecoveryContext } from './daemon-pty-adapter-options'
import type { CheckpointNeeds } from '../checkpointing/daemon-checkpoint-needs'
import { sleptScreenOf } from '../checkpointing/daemon-slept-screen-fold'
import { takeHistoryRecoveryFreeze } from '../checkpointing/daemon-history-recovery-freeze'
import {
  ColdRestorePayloadCache,
  type ColdRestorePayload
} from '../../history/restoration/cold-restore-payload-cache'
import { markMemorySeededForCheckpoint } from '../../history/seed-transfer/terminal-history-seed-segments'
import type { HistoryManager } from '../../history/storage/history-manager'
import type { DaemonCreateOrAttachResult as CreateOrAttachResult } from '../../protocol/daemon-create-or-attach-result'

type ColdRestoresParts = {
  historyManager: HistoryManager | null
  sessions: Pick<DaemonPtySessions, 'active'>
  needs: CheckpointNeeds
  markSessionDirty: (sessionId: string) => void
}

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
    size: { cwd: string; cols: number; rows: number }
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
        historyRecovery.unreadableSessionId === sessionId &&
        result.isNew &&
        historyRecovery.damaged &&
        recoveryFreeze &&
        // A save without the old screen would replace the old text with new output only.
        result.historySeeded === true &&
        cached.kind === 'cold'
      ) {
        // Without this the new shell's output would never be saved.
        this.parts.historyManager.replaceDamagedSession(sessionId, recoveryFreeze, size)
        if (this.parts.historyManager.hasWriter(sessionId)) {
          this.parts.needs.sleptScreens.set(sessionId, sleptScreenOf(cached.payload))
          // Saved even if the shell stays silent: only the window still has the old screen.
          markMemorySeededForCheckpoint(
            sessionId,
            this.parts.needs.full,
            this.parts.needs.lastFullAt,
            this.parts.markSessionDirty
          )
        }
      } else if (historyRecovery.unreadableSessionId === sessionId) {
        this.parts.historyManager.suspendSession(sessionId, recoveryFreeze)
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
