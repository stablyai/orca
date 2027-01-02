import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { isRuntimeScopeForbiddenError } from '../../../../runtime/rpc/calls/runtime-rpc-result'
import { RUNTIME_SCOPE_FORBIDDEN_TOAST_ID } from './worktree-slice-constants'

export function notifyRuntimeScopeForbiddenIfNeeded(error: unknown): boolean {
  if (!isRuntimeScopeForbiddenError(error)) {
    return false
  }
  toast.error(
    translate(
      'auto.store.slices.worktrees.runtimeScopeForbiddenTitle',
      'This connection has limited (mobile) access'
    ),
    {
      id: RUNTIME_SCOPE_FORBIDDEN_TOAST_ID,
      description: translate(
        'auto.store.slices.worktrees.runtimeScopeForbiddenDescription',
        "Workspaces aren't available with mobile access. On the computer running Orca, go to Settings → Remote hosts → This computer and create a link. Use it to reconnect here."
      )
    }
  )
  return true
}
