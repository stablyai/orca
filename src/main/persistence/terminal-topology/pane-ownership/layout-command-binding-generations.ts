// Layout-owner commands and rollback advance generations only for changed bindings, excluding moves/removals.

import type { WorkspaceSessionPartitionId } from '../../../../shared/workspace-session/teammate-homes-session-partition'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import {
  diffStringSets,
  MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
} from '../../../../shared/workspace-layout/layout-cache-oracle-diff'
import { collectLayoutLeafIdsInOrder } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-tree'
import { patchDeltaWorktreeKeysBetween } from '../../../../shared/workspace-layout/persistence/workspace-layout-session-patch-lineage'
import type { WorkspaceSessionState } from '../../../../shared/workspace-session/workspace-session-state-types'
import { bumpPtyBindingGeneration } from '../../loading-store/terminal-bindings/pty-binding-generations'
import type {
  BatchableDurableProfileStateMutation,
  DurableProfileStateMutation,
  StoreRuntimeState
} from '../../loading-store/store-runtime-state'
import {
  failMainLayoutCacheOracle,
  isMainLayoutCacheOracleEnabled
} from '../../../runtime/terminal/surface/layout-cache-oracle-gate'

function bindingsOf(
  layouts: WorkspaceSessionState['terminalLayoutsByTabId'],
  tabIds?: Iterable<string>
): Map<string, string | undefined> {
  const bindings = new Map<string, string | undefined>()
  if (!layouts) {
    return bindings
  }
  const source = tabIds ?? Object.keys(layouts)
  for (const tabId of source) {
    const layout = layouts[tabId]
    if (!layout) {
      continue
    }
    for (const leafId of collectLayoutLeafIdsInOrder(layout.root ?? null)) {
      bindings.set(leafId, layout.ptyIdsByLeafId?.[leafId])
    }
  }
  return bindings
}

function reboundFromMaps(
  was: ReadonlyMap<string, string | undefined>,
  now: ReadonlyMap<string, string | undefined>
): string[] {
  const rebound: string[] = []
  for (const [leafId, ptyId] of now) {
    const changed = was.has(leafId) ? was.get(leafId) !== ptyId : ptyId !== undefined
    if (changed) {
      rebound.push(leafId)
    }
  }
  return rebound
}

/** Changed/new bindings on panes retained after the write. */
export function reboundLeafIds(
  before: WorkspaceSessionState,
  after: WorkspaceSessionState
): string[] {
  const prevLayouts = before.terminalLayoutsByTabId
  const nextLayouts = after.terminalLayoutsByTabId
  if (prevLayouts === nextLayouts) {
    return []
  }
  const changedTabIds = new Set<string>()
  const deltaWorktrees = ORCA_LAYOUT_OWNER_IS_MAIN
    ? patchDeltaWorktreeKeysBetween(before, after)
    : null
  if (deltaWorktrees !== null) {
    for (const wt of deltaWorktrees) {
      for (const tab of before.tabsByWorktree?.[wt] ?? []) {
        if (prevLayouts?.[tab.id] !== nextLayouts?.[tab.id]) {
          changedTabIds.add(tab.id)
        }
      }
      for (const tab of after.tabsByWorktree?.[wt] ?? []) {
        if (prevLayouts?.[tab.id] !== nextLayouts?.[tab.id]) {
          changedTabIds.add(tab.id)
        }
      }
    }
  } else {
    if (nextLayouts) {
      for (const tabId in nextLayouts) {
        if (Object.hasOwn(nextLayouts, tabId) && prevLayouts?.[tabId] !== nextLayouts[tabId]) {
          changedTabIds.add(tabId)
        }
      }
    }
    if (prevLayouts) {
      for (const tabId in prevLayouts) {
        if (Object.hasOwn(prevLayouts, tabId) && nextLayouts?.[tabId] !== prevLayouts[tabId]) {
          changedTabIds.add(tabId)
        }
      }
    }
  }
  const rebound =
    changedTabIds.size === 0
      ? []
      : reboundFromMaps(
          bindingsOf(prevLayouts, changedTabIds),
          bindingsOf(nextLayouts, changedTabIds)
        )
  if (
    (import.meta.env.MODE === 'e2e' || import.meta.env.MODE === 'test') &&
    isMainLayoutCacheOracleEnabled() &&
    Object.keys(nextLayouts ?? {}).length <= MAX_LAYOUT_CACHE_ORACLE_WORKSPACES
  ) {
    const expected = reboundFromMaps(bindingsOf(prevLayouts), bindingsOf(nextLayouts))
    const diff = diffStringSets('reboundLeafIds', rebound, expected)
    if (diff) {
      failMainLayoutCacheOracle(
        'rebound-leaf-ids-changed-tabs',
        `changedTabs=${changedTabIds.size}`,
        [diff]
      )
    }
  }
  return rebound
}

export function raisingBindingGenerations<T>(
  runtime: Pick<StoreRuntimeState, 'ptyBindingGenerations'>,
  hostIds: readonly WorkspaceSessionPartitionId[],
  getSession: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState,
  mutate: () => BatchableDurableProfileStateMutation<T>
): () => BatchableDurableProfileStateMutation<T>
export function raisingBindingGenerations<T>(
  runtime: Pick<StoreRuntimeState, 'ptyBindingGenerations'>,
  hostIds: readonly WorkspaceSessionPartitionId[],
  getSession: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState,
  mutate: () => DurableProfileStateMutation<T>
): () => DurableProfileStateMutation<T>
export function raisingBindingGenerations<T>(
  runtime: Pick<StoreRuntimeState, 'ptyBindingGenerations'>,
  hostIds: readonly WorkspaceSessionPartitionId[],
  getSession: (hostId: WorkspaceSessionPartitionId) => WorkspaceSessionState,
  mutate: () => DurableProfileStateMutation<T>
): () => DurableProfileStateMutation<T> {
  if (!ORCA_LAYOUT_OWNER_IS_MAIN) {
    return mutate
  }
  return () => {
    const before = hostIds.map((hostId) => ({ hostId, session: getSession(hostId) }))
    const result = mutate()
    const rebound = before.flatMap(({ hostId, session }) =>
      reboundLeafIds(session, getSession(hostId)).map((leafId) => ({ hostId, leafId }))
    )
    if (rebound.length === 0) {
      return result
    }
    const bump = (): void =>
      rebound.forEach(({ hostId, leafId }) => bumpPtyBindingGeneration(runtime, hostId, leafId))
    bump()
    return {
      ...result,
      rollback: () => {
        result.rollback?.()
        bump()
      }
    }
  }
}
