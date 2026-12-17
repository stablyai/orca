// Cache oracles for the window's per-write memos: a memo hit must equal a fresh build.

import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import type { HostSessionRouting } from '@/lib/workspace/persistence/workspace-session-host-persistence'
import type { HostRoutingState } from '@/lib/workspace/persistence/host-session-routing-memo'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { MAX_LAYOUT_CACHE_ORACLE_WORKSPACES } from '../../../../../shared/workspace-layout/layout-cache-oracle-diff'
import {
  failRendererLayoutCacheOracle,
  isRendererLayoutCacheOracleEnabled
} from './renderer-open-files-oracle-harness'

/** A workspace's memoized view report against a fresh build of it. */
export function verifyMemoizedView(worktreeId: string, json: string, build: () => unknown): void {
  if (!isRendererLayoutCacheOracleEnabled()) {
    return
  }
  const fresh = JSON.stringify(build())
  if (fresh !== json) {
    failRendererLayoutCacheOracle('window-view-memo', worktreeId, [
      `memoized ${json}`,
      `fresh ${fresh}`
    ])
  }
}

function routingKeysOf(state: HostRoutingState): string[] {
  return [
    ...new Set([
      ...Object.values(selectWorktreesByRepo(state)).flatMap((worktrees) =>
        worktrees.map((w) => w.id)
      ),
      ...Object.keys(state.restoredRuntimeHostIdByWorkspaceSessionKey ?? {}),
      ...Object.keys(state.contestedPrimaryHostBySessionKey ?? {}),
      ...(selectFolderWorkspaces(state) ?? []).map((folder) => folderWorkspaceKey(folder.id))
    ])
  ]
}

function routingOf(keys: readonly string[], routing: HostSessionRouting): string {
  return JSON.stringify({
    hosts: keys.map((key) => [key, routing.hostIdByWorktreeId(key)]),
    claims: [...routing.claims].map(([id, hosts]) => [id, [...hosts]])
  })
}

/** The memoized host routing against a fresh build from the same state. */
export function verifyMemoizedHostRouting(
  state: HostRoutingState,
  memoized: HostSessionRouting,
  build: (state: HostRoutingState) => HostSessionRouting
): void {
  if (!isRendererLayoutCacheOracleEnabled()) {
    return
  }
  const keys = routingKeysOf(state)
  if (keys.length > MAX_LAYOUT_CACHE_ORACLE_WORKSPACES) {
    return
  }
  const before = routingOf(keys, memoized)
  const fresh = routingOf(keys, build(state))
  if (before !== fresh) {
    failRendererLayoutCacheOracle('host-routing-memo', 'buildHostSessionRouting', [
      `memoized ${before}`,
      `fresh ${fresh}`
    ])
  }
}
