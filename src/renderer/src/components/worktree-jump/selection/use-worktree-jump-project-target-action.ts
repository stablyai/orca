import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import { useCallback } from 'react'
import { appStoreActions } from '@/store/actions'
import type { CmdJProjectSearchResult } from '@/components/cmd-j/palette-project-results'
import type { WorktreeJumpPaletteLocalState } from '../state/use-worktree-jump-palette-local-state'

export function useWorktreeJumpProjectTargetAction({
  dismissForSelection,
  focusFallbackSurface,
  previousActiveTabTypeRef,
  previousBrowserFocusTargetRef,
  previousBrowserPageIdRef,
  previousFocusElementRef,
  previousWorktreeIdRef,
  recordFeatureInteraction,
  requestBrowserFocus,
  revealSidebarRow,
  workspaces
}: Pick<
  WorktreeJumpPaletteLocalState,
  | 'previousActiveTabTypeRef'
  | 'previousBrowserFocusTargetRef'
  | 'previousBrowserPageIdRef'
  | 'previousFocusElementRef'
  | 'previousWorktreeIdRef'
> & {
  workspaces: readonly Worktree[]
  dismissForSelection: () => void
  focusFallbackSurface: (preferredElement?: HTMLElement | null) => void
  recordFeatureInteraction: (name: 'cmd-j') => void
  requestBrowserFocus: (req: { pageId: string; target: 'address-bar' | 'webview' }) => void
  revealSidebarRow: (
    rowKey: string,
    options?: { behavior?: 'auto' | 'smooth'; highlight?: boolean }
  ) => void
}): (result: CmdJProjectSearchResult) => void {
  return useCallback(
    (result: CmdJProjectSearchResult) => {
      // Why switch: picking a project row explicitly asks to see it in the workspace list.
      appStoreActions.setSidebarBody('workspaces')
      // The legacy sidebar header key is shared by same-ID checkouts. Reveal an owned row instead.
      const hostId = result.kind === 'project' ? getRepoExecutionHostId(result.repo) : undefined
      const workspace =
        result.kind === 'project' && result.separateTwin
          ? workspaces.find(
              (row) =>
                !row.isArchived &&
                row.repoId === result.repo.id &&
                (getPaletteWorktreeExecutionHostId(row) ?? 'local') === hostId
            )
          : undefined
      if (workspace && hostId) {
        appStoreActions.revealWorktreeInSidebar(workspace.id, {
          executionHostId: hostId,
          highlight: true
        })
      } else {
        revealSidebarRow(result.rowKey, { behavior: 'smooth', highlight: true })
      }
      recordFeatureInteraction('cmd-j')
      dismissForSelection()
      if (previousActiveTabTypeRef.current === 'browser' && previousBrowserPageIdRef.current) {
        requestBrowserFocus({
          pageId: previousBrowserPageIdRef.current,
          target: previousBrowserFocusTargetRef.current
        })
        return
      }
      if (previousWorktreeIdRef.current) {
        focusFallbackSurface(previousFocusElementRef.current)
      }
    },
    [
      dismissForSelection,
      focusFallbackSurface,
      previousActiveTabTypeRef,
      previousBrowserFocusTargetRef,
      previousBrowserPageIdRef,
      previousFocusElementRef,
      previousWorktreeIdRef,
      recordFeatureInteraction,
      requestBrowserFocus,
      revealSidebarRow,
      workspaces
    ]
  )
}
