import { getRepoExecutionHostId } from '#shared/execution-host/execution-host'
import { getManualRepoOrder, normalizeManualRepoOrder } from '#shared/repository/manual-repo-order'
import { projectOrderLists } from '#shared/sidebar-list/catalog/mobile-project-order'
import { assertWslMoveRepoWritable } from '../../../../persistence/moving-wsl-projects/quiescence/wsl-move-scope-guard'
import { readSidebarProjectCatalog } from '../../../sidebar-inputs/catalog/sidebar-project-catalog'
import type { RpcContext } from '../../core'

// Validate against the live store and commit synchronously, without resolving a name or path.
export function applyMobileProjectMove(
  runtime: RpcContext['runtime'],
  input: { id: string; expected: string; delta: 1 | -1 }
): boolean {
  const store = runtime.requireStore()
  const catalog = readSidebarProjectCatalog(store, [])
  const list = projectOrderLists(catalog).find(
    (row) => row.expected === input.expected && row.items.some((item) => item.id === input.id)
  )
  if (!list) {
    return false
  }
  const { items, rank, groupId } = list
  const index = items.findIndex((item) => item.id === input.id)
  const neighbor = items[index + input.delta]
  if (!neighbor) {
    return false
  }
  const repos = store.getRepos()
  const byId = new Map(repos.map((repo) => [repo.id, repo]))
  const repo = byId.get(input.id)
  const other = byId.get(neighbor.id)
  if (
    !repo ||
    !other ||
    byId.size !== repos.length ||
    (repo.projectGroupId ?? null) !== groupId ||
    (other.projectGroupId ?? null) !== groupId ||
    getRepoExecutionHostId(repo) !== getRepoExecutionHostId(other)
  ) {
    return false
  }
  assertWslMoveRepoWritable(store, repo)
  assertWslMoveRepoWritable(store, other)
  if (list.grouped) {
    const beyond = items[index + 2 * input.delta]
    const anchor = rank(neighbor)
    const order = beyond ? anchor + (rank(beyond) - anchor) / 2 : anchor + input.delta
    if (
      !Number.isFinite(order) ||
      (order - anchor) * input.delta <= 0 ||
      (beyond && (rank(beyond) - order) * input.delta <= 0)
    ) {
      return false
    }
    if (!store.moveProjectToGroup(repo, groupId, order)) {
      return false
    }
    runtime.workspaceChanges.notifyReposChanged()
    return true
  }
  if (!store.updateUI || !store.getUI) {
    return false
  }
  const swap = (id: string) => (id === repo.id ? other.id : id === other.id ? repo.id : id)
  const order = normalizeManualRepoOrder([
    ...(store.getUI().manualRepoOrder ?? []),
    ...getManualRepoOrder(repos)
  ])
  const hostId = getRepoExecutionHostId(repo)
  const manualRepoOrder = order.map((entry) =>
    entry.hostId === hostId ? { ...entry, repoId: swap(entry.repoId) } : entry
  )
  const orderedIds = catalog.repos
    .filter((row) => getRepoExecutionHostId(row) === hostId)
    .map((row) => swap(row.id))
  if (!store.parts?.repos?.reorderReposForHost?.(orderedIds, hostId)) {
    return false
  }
  store.updateUI({ manualRepoOrder })
  runtime.workspaceChanges.notifyReposChanged()
  return true
}
