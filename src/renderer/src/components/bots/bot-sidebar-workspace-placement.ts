import type { Worktree } from '../../../../shared/worktree/types'
import { getWorktreeHostIdentity } from '../../../../shared/worktree/host-qualified-identity'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { BotChatWorkspaceLink } from '../../../../shared/bots/bot-chat-tree'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { worktreeOwnerHostIds } from '@/lib/workspace/ownership/workspace-catalog-owner-index'
import { placeLinkedWorkspaces } from '../../../../shared/bots/bot-linked-workspace-placement'
import { isWorktreeRetiredByRemoval } from '../../../../shared/worktree/removal/removal-visibility'
import { parseExecutionHostId } from '../../../../shared/execution-host/execution-host'

const NO_LINKED_ROOTS: Worktree[] = []

export function sidebarWorkspacePlacement(
  hostId: ExecutionHostId,
  links: readonly BotChatWorkspaceLink[] | undefined,
  catalog: Readonly<Record<string, readonly Worktree[]>> | undefined,
  parents: ReadonlyMap<string, readonly Worktree[]> | undefined,
  workspaceChats: Record<string, string>
) {
  if (!catalog || !links?.length) {
    return { roots: NO_LINKED_ROOTS, workspaceChats, linkedChats: undefined }
  }
  const children = new Set<string>()
  for (const siblings of parents?.values() ?? []) {
    for (const child of siblings) {
      children.add(getWorktreeHostIdentity(child))
    }
  }
  const projects = new Set(links.map((link) => getRepoIdFromWorktreeId(link.workspaceId)))
  const rows = [...projects].flatMap((project) => catalog[project] ?? NO_LINKED_ROOTS)
  const eligible = rows.filter(
    (worktree) =>
      !children.has(getWorktreeHostIdentity(worktree)) &&
      !worktree.isArchived &&
      !worktree.isMainWorktree &&
      (!worktree.botOwner || worktree.botOwner.released) &&
      !isWorktreeRetiredByRemoval(worktree) &&
      parseExecutionHostId(worktree.hostId)?.kind !== 'ssh' &&
      worktreeOwnerHostIds(worktree).includes(hostId)
  )
  return placeLinkedWorkspaces(links, eligible, workspaceChats, (worktree) => worktree)
}
