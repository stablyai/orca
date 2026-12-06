import type React from 'react'
import { useShallow } from 'zustand/react/shallow'
import { useAppStore } from '@/store'
import { resolveWorktreeRowOpenInRuntimeOwner } from '@/lib/workspace/ownership/worktree-row-open-in-owner'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { WorktreeOpenInSubMenu } from './WorktreeOpenInMenu'
import { WorktreeRemoteRepoMenuItem, useWorktreeRemoteRepoLink } from './WorktreeRemoteRepoMenuItem'

export function WorktreeRowOpenInSubMenu({
  worktree,
  connectionId,
  showRepoLink,
  disabled
}: {
  worktree: Pick<Worktree, 'id' | 'path' | 'hostId' | 'runtimeOwnerEnvironmentId'>
  connectionId: string | null
  showRepoLink: boolean
  disabled?: boolean
}): React.JSX.Element {
  // Resolve owner only while its menu is open, avoiding per-row work on unrelated store updates.
  const owner = useAppStore(useShallow((s) => resolveWorktreeRowOpenInRuntimeOwner(s, worktree)))
  const ownerConnectionId = owner.connectionId ?? connectionId
  // Fetched when the row menu opens so the item is in place before Open in expands.
  const repoLink = useWorktreeRemoteRepoLink(
    worktree.id,
    worktree.path,
    { ...owner, connectionId: ownerConnectionId },
    showRepoLink
  )
  return (
    <WorktreeOpenInSubMenu
      worktreePath={worktree.path}
      connectionId={ownerConnectionId}
      runtimeEnvironmentId={owner.runtimeEnvironmentId}
      ownerUnresolved={owner.ownerUnresolved}
      workspace={{ workspaceId: worktree.id, hostId: worktree.hostId }}
      disabled={disabled}
      leadingItems={
        <WorktreeRemoteRepoMenuItem
          // A new owner remounts the item so it never keeps the previous owner's link.
          key={`${owner.runtimeEnvironmentId}\0${ownerConnectionId}\0${owner.ownerUnresolved}`}
          link={repoLink}
          worktreeId={worktree.id}
          disabled={disabled}
        />
      }
    />
  )
}
