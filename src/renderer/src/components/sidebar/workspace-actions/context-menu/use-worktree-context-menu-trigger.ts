import { useCallback, useRef, useState } from 'react'
import type { Worktree } from '#shared/worktree/types'
import { parseWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { MenuAnchorPoint } from '@/components/ui/dropdown-menu-point-anchor'
import type { OpenedWorktreeDeleteTarget } from './use-worktree-context-menu-commands'

/** All a closed card menu keeps: how it was last opened, and on which workspaces. */
export function useWorktreeContextMenuTrigger({
  worktree,
  onOpenChange
}: {
  worktree: Worktree
  onOpenChange?: (open: boolean) => void
}) {
  // Delete stays tied to the checkout that opened the menu, including after a same-key replacement.
  const [openedDeleteTarget, setOpenedDeleteTarget] = useState<OpenedWorktreeDeleteTarget | null>(
    null
  )
  // Capture Option/Alt at menu open so Developer visibility cannot move items under the pointer.
  const [developerMenuRevealed, setDeveloperMenuRevealed] = useState(false)
  const [menuPoint, setMenuPoint] = useState<MenuAnchorPoint>({ x: 0, y: 0 })
  const [contextWorktrees, setContextWorktrees] = useState<readonly Worktree[] | null>(null)
  const scopeRef = useRef<HTMLDivElement>(null)
  const contextMenuOpenedAtRef = useRef<number | null>(null)
  const setMenuOpenState = useCallback(
    (open: boolean) => {
      const scope = parseWorkspaceKey(worktree.id)
      setOpenedDeleteTarget(
        open
          ? {
              worktree: {
                id: worktree.id,
                instanceId: worktree.instanceId,
                hostId: worktree.hostId,
                runtimeOwnerEnvironmentId: worktree.runtimeOwnerEnvironmentId
              },
              folderWorkspaceId: scope?.type === 'folder' ? scope.folderWorkspaceId : null
            }
          : null
      )
      if (!open) {
        // Why: the reveal is per-open, so a later plain right-click can't inherit it.
        setDeveloperMenuRevealed(false)
      }
      onOpenChange?.(open)
    },
    [
      onOpenChange,
      worktree.hostId,
      worktree.id,
      worktree.instanceId,
      worktree.runtimeOwnerEnvironmentId
    ]
  )
  return {
    openedDeleteTarget,
    menuOpen: openedDeleteTarget !== null,
    developerMenuRevealed,
    setDeveloperMenuRevealed,
    menuPoint,
    setMenuPoint,
    contextWorktrees,
    setContextWorktrees,
    scopeRef,
    contextMenuOpenedAtRef,
    setMenuOpenState
  }
}

export type WorktreeContextMenuTrigger = ReturnType<typeof useWorktreeContextMenuTrigger>
