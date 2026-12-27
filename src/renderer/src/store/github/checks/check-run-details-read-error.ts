import { createRuntimeRpcAbortError } from '@/runtime/rpc/calls/abortable-runtime-environment-call'
import { translate } from '@/i18n/i18n'
import {
  GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE,
  isGitHubCheckDetailsTimeout
} from '../../../../../shared/github/checks/check-details-deadline'
import { isWslDistroNotRunningRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import { readIpcErrorDetail } from '../../../runtime/errors/ipc-error'

/** The error a failed check-details read surfaces: a timeout, an abort, a stopped WSL distro, or generic. */
export function checkRunDetailsReadError(error: unknown): Error {
  const timeoutMessage = translate(
    'auto.runtime.githubCheckDetailsTimeout.timedOut',
    GITHUB_CHECK_DETAILS_TIMEOUT_MESSAGE
  )
  if (
    isGitHubCheckDetailsTimeout(error) ||
    (error instanceof Error && error.message === timeoutMessage)
  ) {
    return new Error(timeoutMessage)
  }
  if (error instanceof Error && error.name === 'AbortError') {
    return createRuntimeRpcAbortError()
  }
  // A stopped WSL distro says how to start it; a generic failure would hide that.
  return new Error(
    (isWslDistroNotRunningRefusal(error) && readIpcErrorDetail(error)) ||
      translate(
        'auto.store.slices.editor.checkRunDetailsLoadFailed',
        'Failed to load check details.'
      )
  )
}
