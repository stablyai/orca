import { useCallback, useMemo } from 'react'
import { toAiVaultProjectKey } from '#shared/ai-vault/scanning/ai-vault-project-key'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { resolveWorktreeExecutionHost } from '#shared/execution-host/worktree-execution-host-resolution'
import { getIndexedRepoExecutionHostLookup } from '@/lib/workspace/ownership/repo-owner-index'
import { getPaletteWorktreeExecutionHostId } from '@/lib/workspace/search/palette-repo-resolution'
import { useShallow } from '@/store/shallow'
import type { WorktreeJumpPaletteStoreState } from '../state/use-worktree-jump-palette-store-state'
import type { WorktreeJumpPaletteWorktrees } from '../workspaces/use-worktree-jump-palette-worktrees'
import type { WorktreeJumpPaletteFilter } from './use-worktree-jump-palette-filter'

export type ChatWorkspaceInput = Pick<WorktreeJumpPaletteStoreState, 'repos'> &
  Pick<WorktreeJumpPaletteFilter, 'filter'> &
  Pick<WorktreeJumpPaletteWorktrees, 'searchScopeWorktrees'>

type Workspace = ChatWorkspaceInput['searchScopeWorktrees'][number]

export function usePaletteChatWorkspaces(
  { repos, searchScopeWorktrees, filter }: ChatWorkspaceInput,
  hostId: ExecutionHostId | undefined
) {
  const workspaceHost = useCallback(
    (workspace: Workspace) => {
      const explicit = getPaletteWorktreeExecutionHostId(workspace)
      if (explicit) {
        return explicit
      }
      const owner = resolveWorktreeExecutionHost(
        getIndexedRepoExecutionHostLookup(repos),
        workspace
      )
      return owner.kind === 'resolved' ? owner.hostId : null
    },
    [repos]
  )
  const { workspaces, repoIds } = useMemo(() => {
    const workspaces = new Map<string, Workspace>()
    const repoIds = new Set<string>()
    if (hostId) {
      const selected = filter.repoIds.length ? new Set(filter.repoIds) : null
      for (const workspace of searchScopeWorktrees) {
        if ((selected && !selected.has(workspace.repoId)) || workspaceHost(workspace) !== hostId) {
          continue
        }
        workspaces.set(workspace.id, workspace)
        if (selected) {
          repoIds.add(workspace.repoId)
        }
      }
    }
    return { workspaces, repoIds }
  }, [hostId, searchScopeWorktrees, workspaceHost, filter.repoIds])
  // Workspace activity refreshes the list without changing the search.
  const selectProjectKeys = useShallow((ids: ReadonlySet<string>) =>
    filter.repoIds
      .filter((id) => ids.has(id))
      .map((id) => toAiVaultProjectKey(null, id))
      .filter((key) => key !== null)
  )
  return { workspaces, workspaceHost, projectKeys: selectProjectKeys(repoIds) }
}
