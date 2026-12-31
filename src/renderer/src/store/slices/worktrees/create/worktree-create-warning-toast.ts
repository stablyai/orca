import { toast } from 'sonner'
import type { CreateWorktreeResult } from '#shared/worktree/create-types'
import { localizeWslDistroHoldText } from '@/runtime/hosts/wsl/wsl-distro-hold-copy'
import { showLocalBaseRefDriftWarningToast } from './local-base-ref-drift-warning-toast'

/** The host's create warning; a held terminal reads in the user's language, naming its distro. */
export function showWorktreeCreateWarningToast(
  result: Pick<
    CreateWorktreeResult,
    'warning' | 'staleBase' | 'localBaseRefDriftWarning' | 'worktree'
  >
): void {
  // The stale base has its own card; hosts repeat it here for clients that only know `warning`.
  const hostWarning = result.staleBase
    ? result.warning?.split(result.staleBase.message).join('').trim()
    : result.warning
  const warning = hostWarning ? localizeWslDistroHoldText(hostWarning) : undefined
  if (result.localBaseRefDriftWarning) {
    showLocalBaseRefDriftWarningToast(result.localBaseRefDriftWarning, result.worktree, warning)
  } else if (warning) {
    toast.warning(warning)
  }
}
