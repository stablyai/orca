import { isBackendOutcomeUnknown } from '#shared/backend/backend-document-ipc'
import { RETRY_NOT_REPLAYABLE_CODE } from '#shared/orchestration/orchestration-retry-request-id'
import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
export type WorkspaceCreateErrorDisplay = {
  title: string
  message: string
  help?: string
  /** `help` in the start page's words; it has no field called Create From. */
  startPageHelp?: string
  /** It may exist, so making it again is not offered. */
  outcomeUnknown?: true
}

const MISSING_BASE_REF_ANCHOR = 'could not resolve a default base ref'
const BASE_REF_LOOKUP_FAILED_ANCHOR = 'could not look up the default base branch'

export function formatWorkspaceCreateError(error: unknown): WorkspaceCreateErrorDisplay {
  if (error instanceof Error && 'code' in error && error.code === RETRY_NOT_REPLAYABLE_CODE) {
    const mayExist = translate(
      'components.toastFallbacks.workspaceMayExist',
      'This workspace may have been created. Check your workspaces before creating another.'
    )
    return { title: mayExist, message: mayExist, outcomeUnknown: true }
  }
  const message =
    readIpcErrorDetail(error) ??
    translate('components.toastFallbacks.worktreeCreateFailed', 'Failed to create worktree.')

  const normalizedMessage = message.toLowerCase()
  if (normalizedMessage.includes(BASE_REF_LOOKUP_FAILED_ANCHOR)) {
    return {
      title: translate(
        'components.toastFallbacks.baseBranchLookupFailedTitle',
        'Could not look up the base branch'
      ),
      message: translate(
        'components.toastFallbacks.baseBranchLookupFailedMessage',
        "Git failed or timed out while looking up this repo's default base branch."
      ),
      help: translate(
        'components.toastFallbacks.baseBranchLookupFailedHelp',
        'Try again, or select a base branch in Create From.'
      ),
      startPageHelp: translate(
        'startPage.baseBranchLookupFailedHelp',
        'Try again, or pick another branch to start from in Options.'
      )
    }
  }
  if (normalizedMessage.includes(MISSING_BASE_REF_ANCHOR)) {
    return {
      title: translate('auto.lib.workspace.create.error.format.64555d0014', 'No base branch found'),
      message: translate(
        'auto.lib.workspace.create.error.format.37cf0bc991',
        'Orca could not resolve a usable base ref for this workspace.'
      ),
      help: translate(
        'components.toastFallbacks.missingBaseBranchHelp',
        'Create an initial commit (for example on main), or select an existing branch in Create From, then try again.'
      ),
      startPageHelp: translate(
        'startPage.missingBaseBranchHelp',
        'Create an initial commit (for example on main), or pick another branch to start from in Options, then try again.'
      )
    }
  }

  return {
    title: message,
    message,
    ...(isBackendOutcomeUnknown(error) ? { outcomeUnknown: true } : {})
  }
}

export function getWorkspaceCreateErrorToastMessage(error: WorkspaceCreateErrorDisplay): string {
  return error.help ? error.title : error.message
}
