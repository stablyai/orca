import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import { normalizeRuntimePathForComparison } from '../../../../../shared/file-access/cross-platform-path'
import type { Worktree } from '../../../../../shared/worktree/types'
import type { Repo } from '../../../../../shared/repository/repo-types'
import {
  getWorktreeExecutionHostId,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { findIndexedRepoOwnerForHost } from '@/lib/workspace/ownership/repo-owner-index'
import { selectWorktreesByRepo } from '@/store/workspaces/catalog/workspace-record-fields'
import { useAppStore } from '@/store'
import { activateAndRevealWorktree } from '@/lib/workspace/activation/worktree-activation'
import { gitGraphScope } from '@/lib/source-control/graph/git-graph-tab'
import { getRuntimeGitRefs } from '@/runtime/source-control/git/runtime-git-status-client'

export const gitGraphOwnerKey = (scope: ReturnType<typeof gitGraphScope>) =>
  JSON.stringify([scope?.route, scope?.worktree.path])
export function gitGraphWorkspaceCatalog(
  scope: ReturnType<typeof gitGraphScope>,
  state: Pick<
    ReturnType<typeof useAppStore.getState>,
    'repos' | 'worktreesByRepo'
  > = useAppStore.getState()
) {
  if (!scope?.route.executionHostId) {
    return []
  }
  const repo = findIndexedRepoOwnerForHost(
    state.repos,
    scope.worktree.repoId,
    scope.route.executionHostId
  )
  return (selectWorktreesByRepo(state)[scope.worktree.repoId] ?? []).filter(
    (row) =>
      row.id !== scope.worktree.id &&
      getWorktreeExecutionHostId(row, repo ?? undefined) === scope.route.executionHostId
  )
}

type HeadsSnapshot = { members: Map<string, Worktree>; key: string }
const headsByCatalog = new WeakMap<
  readonly Worktree[],
  WeakMap<readonly Repo[], Map<ExecutionHostId, HeadsSnapshot>>
>()

function headsKey(rows: Worktree[]): string {
  return JSON.stringify(rows.map((row) => JSON.stringify([row.id, row.head, row.branch])).sort())
}

export function gitGraphHeadsKey(
  scope: ReturnType<typeof gitGraphScope>,
  state: Pick<
    ReturnType<typeof useAppStore.getState>,
    'repos' | 'worktreesByRepo'
  > = useAppStore.getState()
): string {
  if (!scope) {
    return '[]'
  }
  const own = scope.worktree
  const host = scope.route.executionHostId
  const rows = selectWorktreesByRepo(state)[own.repoId]
  if (!host || !rows?.length) {
    return headsKey([own])
  }
  let catalog = headsByCatalog.get(rows)
  if (!catalog) {
    catalog = new WeakMap()
    headsByCatalog.set(rows, catalog)
  }
  let hosts = catalog.get(state.repos)
  if (!hosts) {
    hosts = new Map()
    catalog.set(state.repos, hosts)
  }
  let snapshot = hosts.get(host)
  if (!snapshot) {
    const repo = findIndexedRepoOwnerForHost(state.repos, own.repoId, host)
    const matching = rows.filter(
      (row) => getWorktreeExecutionHostId(row, repo ?? undefined) === host
    )
    const members = new Map(matching.map((row) => [row.id, row]))
    if (members.size && members.size === matching.length) {
      snapshot = { members, key: headsKey(matching) }
      hosts.set(host, snapshot)
    }
  }
  // Detected-only checkouts and duplicate IDs need the scope's exact own row.
  return snapshot?.members.get(own.id) === own
    ? snapshot.key
    : headsKey([own, ...gitGraphWorkspaceCatalog(scope, state)])
}

export async function switchGitGraphWorkspace(
  scope: ReturnType<typeof gitGraphScope>,
  refId: string,
  isLive: () => boolean
): Promise<void> {
  const hostId = scope?.route.executionHostId
  if (!scope || !hostId || !isLive()) {
    return
  }
  const worktreeId = scope.worktree.id
  const current = () =>
    isLive() &&
    gitGraphOwnerKey(scope) ===
      gitGraphOwnerKey(gitGraphScope(worktreeId, useAppStore.getState(), hostId))
  try {
    const refs = await getRuntimeGitRefs(
      {
        target: scope.target,
        worktreeId: worktreeId,
        worktreePath: scope.worktree.path,
        connectionId: scope.connectionId ?? undefined
      },
      refId
    )
    if (!current()) {
      return
    }
    const path = refs.find((ref) => ref.id === refId)?.worktreePath
    const workspace =
      path &&
      gitGraphWorkspaceCatalog(scope).find(
        (row) =>
          normalizeRuntimePathForComparison(row.path) === normalizeRuntimePathForComparison(path)
      )
    if (workspace) {
      activateAndRevealWorktree(workspace.id, {
        navigationIntent: 'user-open',
        executionHostId: hostId,
        clearSidebarFilters: false
      })
    } else {
      toast.message(
        translate(
          'gitGraph.workspaceClosed',
          "This branch isn't open in another workspace anymore."
        )
      )
    }
  } catch {
    if (current()) {
      toast.message(
        translate(
          'gitGraph.workspaceCheckFailed',
          "Couldn't check this workspace. Try again when connected."
        )
      )
    }
  }
}
