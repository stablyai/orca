import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { unwrapIpcErrorMessage } from '@/runtime/errors/ipc-error'
import { isWslDistroNotRunningRefusal } from '../../../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'
import type { WorkspaceCleanupScanError } from '../../../../../shared/workspace-cleanup/workspace-cleanup'

// Why: past this the notice crowds the workspace list and footer out of the dialog.
const MAX_SHARED_REASON_REPO_NAMES = 10

function isDisconnectedRemoteScanError(message: string): boolean {
  return (
    message === 'SSH provider is unavailable.' ||
    message === 'Remote workspaces are not connected. Reconnect and refresh to check them.'
  )
}

export function formatWorkspaceCleanupScanNotice(
  errors: readonly WorkspaceCleanupScanError[],
  repoNameById: ReadonlyMap<string, string>,
  t: Translate = translate
): string | null {
  const visibleErrors = errors.filter(
    (error) => !isDisconnectedRemoteScanError(error.message ?? '')
  )
  if (visibleErrors.length === 0) {
    return null
  }
  // Repos refused for the same stopped distro share one reason; naming it says how to start it (E9).
  const oneRefusal =
    visibleErrors.every((error) => isWslDistroNotRunningRefusal(error.message)) &&
    new Set(visibleErrors.map((error) => error.message)).size === 1
  if (visibleErrors.length === 1 || oneRefusal) {
    const repoNames = visibleErrors
      .slice(0, MAX_SHARED_REASON_REPO_NAMES)
      .map((error) => formatScanErrorRepoName(error, repoNameById, t))
      .join(', ')
    const reason = formatScanErrorReason(visibleErrors[0].message, t)
    const moreCount = visibleErrors.length - MAX_SHARED_REASON_REPO_NAMES
    if (moreCount > 0) {
      return t(
        'components.workspace.cleanup.scan.sharedReasonWithMore',
        'Could not check {{count}} repositories ({{names}}, +{{moreCount}} more): {{reason}}. Some workspaces may be missing. Refresh to try again.',
        {
          count: visibleErrors.length,
          names: repoNames,
          moreCount,
          reason,
          defaultValue_one:
            'Could not check {{count}} repository ({{names}}, +{{moreCount}} more): {{reason}}. Some workspaces may be missing. Refresh to try again.'
        }
      )
    }
    return t(
      'components.workspace.cleanup.scan.singleError',
      'Could not check {{value0}}: {{value1}}. Some workspaces may be missing. Refresh to try again.',
      { value0: repoNames, value1: reason }
    )
  }
  const repoNames = visibleErrors
    .slice(0, 3)
    .map((error) => formatScanErrorRepoName(error, repoNameById, t))
    .join(', ')
  const moreCount = visibleErrors.length - 3
  return moreCount > 0
    ? t(
        'components.workspace.cleanup.scan.multipleErrorsWithMore',
        'Could not check {{count}} repositories ({{names}}, +{{moreCount}} more). Some workspaces may be missing. Refresh to try again.',
        {
          count: visibleErrors.length,
          names: repoNames,
          moreCount,
          defaultValue_one:
            'Could not check {{count}} repository ({{names}}, +{{moreCount}} more). Some workspaces may be missing. Refresh to try again.'
        }
      )
    : t(
        'components.workspace.cleanup.scan.multipleErrorsCount',
        'Could not check {{count}} repositories ({{names}}). Some workspaces may be missing. Refresh to try again.',
        {
          count: visibleErrors.length,
          names: repoNames,
          defaultValue_one:
            'Could not check {{count}} repository ({{names}}). Some workspaces may be missing. Refresh to try again.'
        }
      )
}

export function formatWorkspaceCleanupReadyToast(workspaceCount: number): string {
  if (workspaceCount === 0) {
    return translate('components.workspace.cleanup.scan.noWorkspaces', 'No workspaces found.')
  }
  return translate('components.workspace.cleanup.scan.readyCount', '{{count}} workspaces found.', {
    count: workspaceCount,
    defaultValue_one: '{{count}} workspace found.'
  })
}

function formatScanErrorRepoName(
  error: Partial<WorkspaceCleanupScanError>,
  repoNameById: ReadonlyMap<string, string>,
  t: Translate = translate
): string {
  const repoName = error.repoName?.trim()
  if (repoName) {
    return repoName
  }
  const fallback = error.repoId ? repoNameById.get(error.repoId)?.trim() : ''
  return fallback || t('components.workspace.cleanup.scan.fallbackRepository', 'a repository')
}

function formatScanErrorReason(message: string | undefined, t: Translate = translate): string {
  if (!message || message === 'Could not scan workspace cleanup for this repository.') {
    return t('components.workspace.cleanup.scan.gitListFailed', 'Git could not list worktrees')
  }
  // Main's refusal text carries its matching code (e.g. an offline WSL bridge); show the locale's copy.
  return (unwrapIpcErrorMessage(message, t) ?? message).replace(/\.$/, '')
}
