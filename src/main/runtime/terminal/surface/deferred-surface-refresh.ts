import type { MainPaneBinding } from './main-pane-verdict'
import type { MainTerminalSurfaces } from './terminal-surface-index'
import { findAssembledLeaf } from './terminal-surface-assembled'
import type { MainTerminalSurfacesHost } from './main-terminal-surfaces-host'

/** Return the main-owned binding; start/failure/sleep status prevents treating its stored terminal as live. */
export function resolveMainPaneBinding(
  surfaces: MainTerminalSurfaces,
  paneStartFact: MainTerminalSurfacesHost['paneStartFact'],
  tabId: string,
  leafId: string
): MainPaneBinding | null {
  const facts = surfaces.paneFacts.get(`${tabId}::${leafId}`)
  if (!facts) {
    return null
  }
  const fastLeaf = findAssembledLeaf(surfaces, tabId, leafId)
  const pane =
    fastLeaf !== undefined
      ? fastLeaf
      : surfaces.leaves.find((leaf) => leaf.tabId === tabId && leaf.leafId === leafId)
  if (!pane) {
    return null
  }
  const started = paneStartFact(`${tabId}:${leafId}`, facts.binding)
  const status = started?.status ?? (facts.sleeping ? 'sleeping' : null)
  return {
    ptyId: pane.ptyId,
    hasStatus: status !== null,
    starting: status === 'starting' || status === 'resuming'
  }
}

/** Merge a suppressed refresh request into pending quit-deferred row refresh state. */
export function mergeDeferredSurfaceRefresh(
  current: 'all' | 'changed' | null,
  also: Set<string>,
  only: Iterable<string> | undefined,
  changedOnly: boolean
): 'all' | 'changed' | null {
  if (only === undefined) {
    return current === 'all' || !changedOnly ? 'all' : 'changed'
  }
  if (current !== 'all') {
    for (const worktreeId of only) {
      also.add(worktreeId)
    }
  }
  return current
}

export type GraphInstallRowRefreshPlan =
  | { kind: 'noop' }
  | {
      kind: 'refresh'
      only?: Iterable<string>
      changedOnly: boolean
      extraTargets?: ReadonlySet<string>
    }

/** Coalesce queued microtask row refreshes with a graph-install refresh scope. */
export function planGraphInstallRowRefresh(args: {
  scope: 'all' | readonly string[]
  changedOnly?: boolean
  pendingRefresh: 'all' | 'changed' | null
  pendingAlso: ReadonlySet<string>
  seeded: boolean
}): GraphInstallRowRefreshPlan {
  const { scope, changedOnly, pendingRefresh, pendingAlso, seeded } = args
  if (scope === 'all' || pendingRefresh === 'all') {
    return { kind: 'refresh', changedOnly: changedOnly ?? seeded }
  }
  if (pendingRefresh === 'changed') {
    const extraTargets = new Set<string>(scope)
    for (const worktreeId of pendingAlso) {
      extraTargets.add(worktreeId)
    }
    return {
      kind: 'refresh',
      changedOnly: seeded,
      ...(extraTargets.size > 0 ? { extraTargets } : {})
    }
  }
  if (scope.length === 0 && pendingAlso.size === 0) {
    return { kind: 'noop' }
  }
  const only =
    pendingAlso.size === 0
      ? scope
      : scope.length === 0
        ? pendingAlso
        : new Set([...scope, ...pendingAlso])
  return { kind: 'refresh', only, changedOnly: changedOnly ?? seeded }
}

/** Pending main-owned row refresh state shared by scheduled microtasks, quit deferral, and graph installs. */
export class PendingRowRefreshQueue {
  refreshNext: 'all' | 'changed' | null = null
  refreshAlso = new Set<string>()

  get hasPending(): boolean {
    return this.refreshNext !== null || this.refreshAlso.size > 0
  }

  queue(refresh?: 'all' | 'changed'): void {
    this.refreshNext = this.refreshNext === 'all' ? 'all' : (refresh ?? this.refreshNext)
  }

  defer(only: Iterable<string> | undefined, changedOnly: boolean): void {
    this.refreshNext = mergeDeferredSurfaceRefresh(
      this.refreshNext,
      this.refreshAlso,
      only,
      changedOnly
    )
  }

  addWorktrees(worktreeIds: Iterable<string>): void {
    for (const worktreeId of worktreeIds) {
      this.refreshAlso.add(worktreeId)
    }
  }

  clear(): void {
    this.refreshNext = null
    this.refreshAlso.clear()
  }

  take(): { refresh: 'all' | 'changed' | null; also: Set<string> } {
    const refresh = this.refreshNext
    const also = this.refreshAlso
    this.refreshNext = null
    this.refreshAlso = new Set()
    return { refresh, also }
  }

  drain(
    refreshRows: (only?: Iterable<string>, changedOnly?: boolean) => boolean,
    unseededChangedOnly?: () => boolean
  ): {
    refresh: 'all' | 'changed' | null
    alsoCount: number
    rowsChanged: boolean
  } {
    const { refresh, also } = this.take()
    let rowsChanged = false
    if (refresh === 'changed' && unseededChangedOnly) {
      rowsChanged = unseededChangedOnly()
      if (also.size > 0) {
        rowsChanged = refreshRows(also) || rowsChanged
      }
      return { refresh: null, alsoCount: also.size, rowsChanged }
    }
    if (refresh) {
      rowsChanged = refreshRows(undefined, refresh === 'changed') || rowsChanged
    }
    if (also.size > 0 && refresh !== 'all') {
      rowsChanged = refreshRows(also) || rowsChanged
    }
    return { refresh, alsoCount: also.size, rowsChanged }
  }
}
