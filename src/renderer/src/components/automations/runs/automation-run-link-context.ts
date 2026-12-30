import { useMemo } from 'react'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import type { NativeChatFileLinkContext } from '../../native-chat/links/actions/native-chat-file-link-context'
import type { AutomationsPageListState } from '../listing/use-automations-page-list-state'

export type AutomationRunLinkTarget = {
  worktree: { id: string; path: string } | null
  runtimeEnvironmentId: string | null
  catalogHostId: ExecutionHostId | null
  workspaceRemoved: boolean
}

export function useAutomationRunLinkTarget(
  selectedRunTarget: ReturnType<AutomationsPageListState['runTargetFor']> | null,
  workspaceRemoved: boolean
): AutomationRunLinkTarget | null {
  const worktreeId = selectedRunTarget?.worktree?.id ?? null
  const worktreePath = selectedRunTarget?.worktree?.path ?? null
  const runtimeEnvironmentId = selectedRunTarget?.ownerEnvironmentId ?? null
  const catalogHostId = selectedRunTarget?.workspaceCatalogHostId ?? null
  const hasSelectedRun = selectedRunTarget !== null
  return useMemo<AutomationRunLinkTarget | null>(
    () =>
      hasSelectedRun
        ? {
            worktree: worktreeId && worktreePath ? { id: worktreeId, path: worktreePath } : null,
            runtimeEnvironmentId,
            catalogHostId,
            workspaceRemoved
          }
        : null,
    [
      hasSelectedRun,
      worktreeId,
      worktreePath,
      runtimeEnvironmentId,
      catalogHostId,
      workspaceRemoved
    ]
  )
}

/** Workspace-scoped link context when the run's worktree is still known. */
export function resolveAutomationRunFileLinkContext(
  target: AutomationRunLinkTarget | null
): NativeChatFileLinkContext | null {
  if (!target?.worktree) {
    return null
  }
  return {
    worktreeId: target.worktree.id,
    worktreePath: target.worktree.path,
    runtimeEnvironmentId: target.runtimeEnvironmentId
  }
}

/** Only a confirmed local run whose workspace was removed may open absolute local `file://` links. */
export function canOpenLocalFileWithoutWorkspace(target: AutomationRunLinkTarget | null): boolean {
  return (
    target !== null &&
    target.workspaceRemoved &&
    target.runtimeEnvironmentId === null &&
    target.catalogHostId === LOCAL_EXECUTION_HOST_ID
  )
}

/** `file:` URLs always name absolute paths, unlike bare hrefs that would need a launch directory. */
export function isFileUriHref(href: string | undefined): href is string {
  return /^file:/i.test(href?.trim() ?? '')
}
