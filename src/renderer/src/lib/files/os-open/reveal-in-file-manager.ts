import { toast } from 'sonner'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getLocalFileManager } from './local-file-manager-label'
import {
  getLocalPathOpenOwnerForRoute,
  getLocalPathOpenOwnerHostId,
  isRevealOrEditorOpenBlocked,
  showLocalPathOpenBlockedToast,
  type LocalPathOpenOwner
} from './local-path-open-guard'
import { getWindowsPathAccess } from './windows-path-access'
import { resolveRuntimeOpenInOwner } from '../../workspace/ownership/worktree-row-open-in-owner'
import { getResolvedExecutionHostIdForWorktree } from '../../workspace/ownership/resolved-worktree-execution-host'
import type { WorktreeRuntimeOwnerState } from '../../workspace/ownership/worktree-runtime-owner-state'
import { getConnectionIdFromState } from '../../workspace/ownership/connection-owner-resolution'
import type { AppState } from '@/store/types'

/** Menu label for showing a path in the OS file manager, as each platform names it. */
export function getRevealInFileManagerLabel(t: Translate = translate): string {
  switch (getLocalFileManager()) {
    case 'finder':
      return t('auto.components.right.sidebar.FileExplorerRow.revealInFinder', 'Reveal in Finder')
    case 'file-explorer':
      return t(
        'auto.components.right.sidebar.FileExplorerRow.revealInFileExplorer',
        'Reveal in File Explorer'
      )
    case 'file-manager':
      return t(
        'auto.components.right.sidebar.FileExplorerRow.openContainingFolder',
        'Open Containing Folder'
      )
  }
}

/** Menu label for saving a remote file locally and showing it in the OS file manager. */
export function getDownloadAndRevealInFileManagerLabel(t: Translate = translate): string {
  switch (getLocalFileManager()) {
    case 'finder':
      return t(
        'auto.components.terminal.pane.TerminalLinkActionPopover.downloadRevealInFinder',
        'Download & reveal in Finder'
      )
    case 'file-explorer':
      return t(
        'auto.components.terminal.pane.TerminalLinkActionPopover.downloadRevealInFileExplorer',
        'Download & reveal in File Explorer'
      )
    case 'file-manager':
      return t(
        'auto.components.terminal.pane.TerminalLinkActionPopover.downloadOpenContainingFolder',
        'Download & open containing folder'
      )
  }
}

/** Resolve file owner from route and catalog: an unstamped server tab can appear local by route alone. */
export function getWorkspaceFileRevealOwner(
  state: WorktreeRuntimeOwnerState,
  worktreeId: string | null | undefined,
  route: { connectionId?: string | null; runtimeEnvironmentId?: string | null }
): ExecutionHostId | 'unresolved' {
  const routeOwner = getLocalPathOpenOwnerForRoute(route)
  if (worktreeId && getWindowsPathAccess(routeOwner)) {
    return getLocalPathOpenOwnerForRoute(
      resolveRuntimeOpenInOwner(state, worktreeId, {
        executionHostId: null,
        runtimeEnvironmentId: route.runtimeEnvironmentId ?? null
      })
    )
  }
  if (routeOwner !== LOCAL_EXECUTION_HOST_ID || !worktreeId) {
    return routeOwner
  }
  return getResolvedExecutionHostIdForWorktree(state, worktreeId) ?? 'unresolved'
}

/** Owner of an open editor file, as the editor header resolves it for Reveal and Copy Path. */
export function getOpenFileRevealOwner(
  state: AppState,
  file: {
    worktreeId: string
    externalSshTargetId?: string | null
    runtimeEnvironmentId?: string | null
  }
): ExecutionHostId | 'unresolved' {
  return getWorkspaceFileRevealOwner(state, file.worktreeId, {
    connectionId: file.externalSshTargetId ?? getConnectionIdFromState(state, file.worktreeId),
    runtimeEnvironmentId: file.runtimeEnvironmentId
  })
}

function showRevealFailureToast(reason: 'launch-failed' | 'not-found'): void {
  toast.error(
    reason === 'launch-failed'
      ? translate('auto.lib.reveal.in.file.manager.launchFailed', 'Could not reveal the file.')
      : translate(
          'auto.lib.reveal.in.file.manager.notFound',
          'File not found. It may have been moved or deleted.'
        )
  )
}

/** Shows a path in the OS file manager when this computer can reach it, and says why when it cannot. */
export async function revealInFileManager(
  path: string,
  owner: LocalPathOpenOwner,
  { isCurrent = () => true }: { isCurrent?: () => boolean } = {}
): Promise<boolean> {
  const ownerHostId = getLocalPathOpenOwnerHostId(owner)
  if (isRevealOrEditorOpenBlocked(owner) || ownerHostId === 'unresolved') {
    if (isCurrent()) {
      showLocalPathOpenBlockedToast()
    }
    return false
  }
  let result: Awaited<ReturnType<typeof window.api.shell.openInFileManager>>
  try {
    result = await window.api.shell.openInFileManager(path, ownerHostId)
  } catch {
    if (isCurrent()) {
      showRevealFailureToast('launch-failed')
    }
    return false
  }
  if (result.ok) {
    return true
  }
  if (!isCurrent()) {
    return false
  }
  if (result.reason === 'remote-runtime-unsupported') {
    showLocalPathOpenBlockedToast()
    return false
  }
  showRevealFailureToast(result.reason === 'launch-failed' ? 'launch-failed' : 'not-found')
  return false
}
