import { translate } from '@/i18n/i18n'
import { readIpcErrorDetail } from '@/runtime/errors/ipc-error'
export type WorkspaceCreateErrorDisplay = {
  title: string
  message: string
  help?: string
  /** `help` in the start page's words; it has no field called Create From. */
  startPageHelp?: string
}

const MISSING_BASE_REF_ANCHOR = 'could not resolve a default base ref'
const BASE_REF_LOOKUP_FAILED_ANCHOR = 'could not look up the default base branch'

export function formatWorkspaceCreateError(error: unknown): WorkspaceCreateErrorDisplay {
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
    message
  }
}

/** Says which workspace it was, once the form holds the next one's name. */
export function nameFailedWorkspace(
  name: string,
  error: WorkspaceCreateErrorDisplay | null
): WorkspaceCreateErrorDisplay {
  const failed = translate(
    'components.toastFallbacks.namedWorkspaceNotCreated',
    '“{{name}}” was not created.',
    { name }
  )
  if (!error) {
    return { title: failed, message: failed }
  }
  return error.help
    ? { ...error, title: `${failed} ${error.title}` }
    : { title: failed, message: `${failed} ${error.message}` }
}

export function getWorkspaceCreateErrorToastMessage(error: WorkspaceCreateErrorDisplay): string {
  return error.help ? error.title : error.message
}
