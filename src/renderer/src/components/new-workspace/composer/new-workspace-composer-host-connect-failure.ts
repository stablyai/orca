import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { toastSshConnectFailure } from '@/ssh/ssh-connect-failure-toast'
import { SshConnectUiTimeoutError } from '@/ssh/ssh-connect-ui-timeout'
import type { NeedsSetupProjectHostOption } from '../../../lib/workspace/creation/project-host-setup-options'

export function toastHostConnectFailure(
  action: NonNullable<NeedsSetupProjectHostOption['connectAction']>,
  error: unknown
): void {
  const fallback = translate(
    'auto.components.NewWorkspaceComposerCard.hostConnectionFailed',
    'Connection failed'
  )
  if (action.kind === 'ssh') {
    if (error instanceof SshConnectUiTimeoutError) {
      toast.error(error.message)
      return
    }
    // Why: the composer connects local SSH targets only; runtime-owned targets are excluded from run targets.
    toastSshConnectFailure(action.targetId, error, fallback)
    return
  }
  // Why: a typed envelope failure already carries the host's message; only IPC wrappers need stripping.
  toast.error(
    error instanceof RuntimeRpcCallError ? error.message : extractIpcErrorMessage(error, fallback)
  )
}
