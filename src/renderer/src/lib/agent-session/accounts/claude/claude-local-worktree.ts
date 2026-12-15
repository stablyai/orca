import type { Worktree } from '../../../../../../shared/worktree/types'
import { splitWorktreeId } from '../../../../../../shared/worktree/id'
import { parseWorkspaceKey } from '../../../../../../shared/workspace/identity/workspace-scope'

type AccountRow = Pick<
  Worktree,
  'id' | 'displayName' | 'claudeAccount' | 'hostId' | 'runtimeOwnerEnvironmentId'
>
export type ClaudeWorktrees = Readonly<Record<string, readonly AccountRow[] | undefined>>

export function localClaudeWorktree(rows: ClaudeWorktrees | undefined, workspaceId: string) {
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    return undefined
  }
  const id = scope?.type === 'worktree' ? scope.worktreeId : workspaceId
  const repoId = splitWorktreeId(id)?.repoId
  return repoId
    ? rows?.[repoId]?.find(
        (row) =>
          row.id === id && !row.runtimeOwnerEnvironmentId && (row.hostId ?? 'local') === 'local'
      )
    : undefined
}
