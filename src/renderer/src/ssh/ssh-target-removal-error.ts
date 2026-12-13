import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { extractIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { hasRuntimeRpcErrorCode } from '../../../shared/remote-runtime/rpc/runtime-rpc-error-code'
import { SSH_REMOVE_MANAGED_ACTIVE } from '../../../shared/remote-runtime/ssh/ssh-target-removal-refusal'

export function sshTargetRemovalErrorMessage(
  error: unknown,
  fallback: string,
  t: Translate = translate
): string {
  if (hasRuntimeRpcErrorCode(error, SSH_REMOVE_MANAGED_ACTIVE)) {
    return t(
      'settings.ssh.errors.removeManagedActive',
      'Orca runs on this host. In Settings › Remote Orca Servers, choose Stop…, or Forget… if the host is gone.'
    )
  }
  return extractIpcErrorMessage(error, fallback)
}
