// A server keeps one order for its own projects (repo.reorder), shared by every client it serves.
// A client's saved manualRepoOrder still decides where that server's projects sit among other hosts'.
import type { AppState } from '../types'
import type { Repo } from '../../../../shared/repository/repo-types'
import type { ManualRepoOrderEntry } from '../../../../shared/ui-chrome/ui-chrome-types'
import {
  getRepoExecutionHostId,
  parseRoutableExecutionHostId,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { applyManualRepoOrder } from '../../../../shared/repository/manual-repo-order'
import type { FetchedRepoCatalog } from './repo-catalog-merge'

type HostReorderState = { pending: number; epoch: number }

const reorderStateByStore = new WeakMap<() => AppState, Map<string, HostReorderState>>()

function getHostReorderState(get: () => AppState, hostId: string): HostReorderState {
  let byHost = reorderStateByStore.get(get)
  if (!byHost) {
    byHost = new Map()
    reorderStateByStore.set(get, byHost)
  }
  let state = byHost.get(hostId)
  if (!state) {
    state = { pending: 0, epoch: 0 }
    byHost.set(hostId, state)
  }
  return state
}

/** Marks a reorder this client sends to a server; call the returned function once the server answers. */
export function beginRuntimeHostReorder(get: () => AppState, hostId: string): () => void {
  const state = getHostReorderState(get, hostId)
  state.pending += 1
  state.epoch += 1
  let ended = false
  return () => {
    if (!ended) {
      ended = true
      state.pending -= 1
    }
  }
}

/** Read just before requesting a server's list. `undefined` means that list must not reorder this client. */
export function readRuntimeHostOrderEpoch(get: () => AppState, hostId: string): number | undefined {
  const state = reorderStateByStore.get(get)?.get(hostId)
  if (!state) {
    return 0
  }
  return state.pending > 0 ? undefined : state.epoch
}

function isRuntimeHostOrderCurrent(
  get: () => AppState,
  hostId: string,
  epochAtRequest: number | undefined
): boolean {
  if (epochAtRequest === undefined) {
    return false
  }
  const state = reorderStateByStore.get(get)?.get(hostId)
  // Why: a list requested before this client's own reorder reached the server still shows the old order.
  return !state || (state.pending === 0 && state.epoch === epochAtRequest)
}

/** Puts one host's rows in `hostOrder` inside the places those rows already hold; other hosts' rows stay put. */
export function adoptHostRepoOrder(
  repos: readonly Repo[],
  hostId: ExecutionHostId,
  hostOrder: readonly string[]
): readonly Repo[] {
  const rankById = new Map(hostOrder.map((id, index) => [id, index]))
  const slots: number[] = []
  const rows: Repo[] = []
  repos.forEach((repo, index) => {
    if (rankById.has(repo.id) && getRepoExecutionHostId(repo) === hostId) {
      slots.push(index)
      rows.push(repo)
    }
  })
  const ordered = rows.toSorted(
    (left, right) => (rankById.get(left.id) ?? 0) - (rankById.get(right.id) ?? 0)
  )
  if (ordered.every((repo, index) => repo === rows[index])) {
    return repos
  }
  const next = [...repos]
  slots.forEach((slot, index) => {
    next[slot] = ordered[index]
  })
  return next
}

/** Rewrites a saved order so one host's entries follow `repos`, reusing the positions those entries hold. */
export function withHostRepoOrder(
  order: ManualRepoOrderEntry[],
  repos: readonly Repo[],
  hostId: ExecutionHostId
): ManualRepoOrderEntry[] {
  // Why: an empty saved order leaves the store's row order in charge, and that row order already moved.
  if (order.length === 0) {
    return order
  }
  const hostRepoIds = repos
    .filter((repo) => getRepoExecutionHostId(repo) === hostId)
    .map((repo) => repo.id)
  const present = new Set(hostRepoIds)
  const ranked = new Set<string>()
  const slots: number[] = []
  const next = [...order]
  order.forEach((entry, index) => {
    if (entry.hostId === hostId && present.has(entry.repoId)) {
      ranked.add(entry.repoId)
      slots.push(index)
    }
  })
  // Rows the saved order never ranked sort last, so they take new places at its end.
  for (const repoId of hostRepoIds) {
    if (!ranked.has(repoId)) {
      slots.push(next.length)
      next.push({ hostId, repoId })
    }
  }
  let changed = next.length !== order.length
  hostRepoIds.forEach((repoId, index) => {
    const slot = slots[index]
    if (next[slot].repoId !== repoId || next[slot].hostId !== hostId) {
      next[slot] = { hostId, repoId }
      changed = true
    }
  })
  return changed ? next : order
}

/**
 * Orders a merged catalog by this client's saved order, as every fetch did; for a server's list, that
 * server's projects then take the server's order. `manualRepoOrder` is set only when it changed.
 */
export function orderFetchedCatalogRepos(args: {
  get: () => AppState
  catalog: Pick<FetchedRepoCatalog, 'hostId' | 'repos'>
  repos: readonly Repo[]
  manualRepoOrder: ManualRepoOrderEntry[]
  orderEpochAtRequest: number | undefined
}): { repos: readonly Repo[]; manualRepoOrder?: ManualRepoOrderEntry[] } {
  const ordered = applyManualRepoOrder(args.repos, args.manualRepoOrder)
  const hostId = args.catalog.hostId
  if (
    parseRoutableExecutionHostId(hostId)?.kind !== 'runtime' ||
    !isRuntimeHostOrderCurrent(args.get, hostId, args.orderEpochAtRequest)
  ) {
    return { repos: ordered }
  }
  const adopted = adoptHostRepoOrder(
    ordered,
    hostId,
    args.catalog.repos.map((repo) => repo.id)
  )
  if (adopted === ordered) {
    return { repos: ordered }
  }
  const manualRepoOrder = withHostRepoOrder(args.manualRepoOrder, adopted, hostId)
  return manualRepoOrder === args.manualRepoOrder
    ? { repos: adopted }
    : { repos: adopted, manualRepoOrder }
}

/** Saves a saved order a server's list rewrote, so the next start opens in the server's order. */
export function persistAdoptedRepoOrder(manualRepoOrder: ManualRepoOrderEntry[] | undefined): void {
  if (!manualRepoOrder) {
    return
  }
  const warn = (error: unknown): void => {
    console.warn('[repos] Could not save the project order a server sent:', error)
  }
  try {
    void Promise.resolve(window.api.ui.set({ manualRepoOrder })).catch(warn)
  } catch (error) {
    warn(error)
  }
}
