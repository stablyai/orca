import { useAppStore } from '@/store/index'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import {
  activationTreatsNoteAsFinished,
  isWorkspaceSleepRecord
} from '../../../../../shared/workspace/lifecycle/workspace-sleep'

// A stranded workspace sleep record is the only handle to an unfinished session, never passive history.
export function sweepTreatsAsFinished(record: SleepingAgentSessionRecord): boolean {
  return activationTreatsNoteAsFinished(record) && !isWorkspaceSleepRecord(record)
}

const unsentPaneKeysByWorktree = new Map<string, string[]>()

// Main saves the records and layout commands name only listed tabs, so main must drop these itself.
export function settleSweptRecord(record: SleepingAgentSessionRecord): void {
  useAppStore.getState().clearSleepingAgentSession(record.paneKey)
  const { worktreeId, paneKey } = record
  const unsent = unsentPaneKeysByWorktree.get(worktreeId)
  if (unsent) {
    unsent.push(paneKey)
    return
  }
  const paneKeys = [paneKey]
  unsentPaneKeysByWorktree.set(worktreeId, paneKeys)
  void Promise.resolve()
    .then(() => {
      unsentPaneKeysByWorktree.delete(worktreeId)
      return window.api.worktrees.retireStrandedSleepRecords({ worktreeId, paneKeys })
    })
    .catch((error: unknown) =>
      console.warn('[sleep-resume] could not retire stranded sleep records', error)
    )
}
