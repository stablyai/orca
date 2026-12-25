// Store-free so the terminal slice can retire a record without re-entering its own creation.
import type {
  SleepingAgentSessionRecord,
  TerminalLaunchResult
} from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import type { AutomaticAgentResumeClaim } from '@/store/terminals/terminal-contracts'
import type { TerminalTabCloseReason } from '@/store/terminals/retirement/terminal-tab-retirement'

const unsentPaneKeysByWorktree = new Map<string, string[]>()

// Main saves the records and layout commands name only listed tabs, so main must drop these itself.
export function retireSleepRecordInMain({
  worktreeId,
  paneKey
}: Pick<SleepingAgentSessionRecord, 'worktreeId' | 'paneKey'>): void {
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

/** A bound start spends the record it resumed; an unverifiable refusal keeps it for a later try. */
export function retireStartedSweptRecord(
  record: SleepingAgentSessionRecord | undefined,
  result: Pick<TerminalLaunchResult, 'agentResumeRefused'> | null
): void {
  if (record && result?.agentResumeRefused !== 'unverifiable') {
    retireSleepRecordInMain(record)
  }
}

/** The user closed the tab that claimed this record; until its start is answered, main would reopen it. */
export function retireClaimedSleepRecord(
  closeReason: TerminalTabCloseReason | undefined,
  claim: AutomaticAgentResumeClaim | undefined
): void {
  if (closeReason === 'user' && claim) {
    retireSleepRecordInMain({ worktreeId: claim.worktreeId, paneKey: claim.recordPaneKey })
  }
}
