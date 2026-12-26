import { useAppStore } from '@/store/index'
import type { CodexAccountSelectionTarget } from '../../../../shared/agent-accounts/codex/codex-selection-lane'
import {
  findClaudeWslSwitchSessions,
  queuedClaudeWslRestartsOnAccount
} from '../agent-session/accounts/claude/claude-wsl-switch-sessions'
import { claudeAccountSwitchCopy } from './account-switch-copy'
import { applySmartSwitchSessions } from './account-switch-smart-sessions'
import {
  announceAccountRestart,
  dismissHostAskToast,
  warnStrandedAccountSessions
} from './account-switch-toasts'

const TOAST_ID = 'claude-wsl-account-switch-held'
let latest = 0

/** A pick for a WSL distro restarts its idle Claude terminals: Orca's host can't move those. */
export function restartClaudeWslSessions(args: {
  target: CodexAccountSelectionTarget
  from: { id: string | null; label: string }
  to: { id: string | null; label: string }
}): 'show-confirmation' | 'handled' {
  const { target, from, to } = args
  if (from.id === to.id) {
    return 'show-confirmation'
  }
  const pick = ++latest
  dismissHostAskToast(TOAST_ID)
  const store = useAppStore.getState()
  // A queued restart uses whatever is selected when it runs.
  queuedClaudeWslRestartsOnAccount(target, to.id).forEach(store.consumePendingPaneAccountRestart)
  const policy = store.settings?.claudeAccountSwitchRunningSessions ?? 'ask'
  if (policy === 'keep') {
    return 'show-confirmation'
  }
  const copy = claudeAccountSwitchCopy()
  const { move, behind, unchecked, elsewhere } = findClaudeWslSwitchSessions({
    target,
    fromAccountId: from.id,
    toAccountId: to.id
  })
  const untold = unchecked + (move.length > 0 ? 0 : behind)
  if (untold > 0) {
    warnStrandedAccountSessions(copy, untold, from.label)
  }
  if (move.length === 0) {
    return 'show-confirmation'
  }
  const queueRestarts = (ptyIds: string[]) =>
    useAppStore.getState().queuePaneAccountRestarts(ptyIds, 'claude')
  const otherNotMoved = behind + elsewhere
  if (policy === 'restart') {
    queueRestarts(move.map(({ ptyId }) => ptyId))
    announceAccountRestart(copy, move.length, to.label, otherNotMoved)
  } else {
    applySmartSwitchSessions({
      copy,
      sessions: move,
      nextAccountLabel: to.label,
      otherNotMoved,
      toastId: TOAST_ID,
      isCurrent: () => pick === latest,
      queueRestarts
    })
  }
  return 'handled'
}
