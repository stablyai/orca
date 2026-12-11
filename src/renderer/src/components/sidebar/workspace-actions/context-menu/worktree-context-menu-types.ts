import type React from 'react'
import type { Worktree } from '../../../../../../shared/worktree/types'

export type WorktreeContextMenuOpenRequest = {
  nonce: number
  point: { x: number; y: number }
  developerMenuRevealed: boolean
  openedFromAgentRow: boolean
  contextWorktrees: readonly Worktree[]
}

export type WorktreeContextMenuProps = {
  worktree: Worktree
  children: React.ReactNode
  contentClassName?: string
  selectedWorktrees?: readonly Worktree[]
  onContextMenuSelect?: (event: React.MouseEvent<HTMLElement>) => readonly Worktree[]
  onAssignWorkspaceStatus?: (worktreeIds: readonly string[], status: string) => void
  onOpenChange?: (open: boolean) => void
  onLifecycleComplete?: () => void
}

export type WorktreeContextMenuActiveProps = WorktreeContextMenuProps & {
  openRequest: WorktreeContextMenuOpenRequest
  externalScopeRef?: React.RefObject<HTMLDivElement | null>
  externalOpenedAtRef?: React.MutableRefObject<number | null>
}

export function buildOpenedDeleteTarget(worktree: Worktree, folderWorkspaceId: string | null) {
  return {
    worktree: { id: worktree.id, instanceId: worktree.instanceId, hostId: worktree.hostId },
    folderWorkspaceId
  }
}
