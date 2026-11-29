// Whether a teammate opened a tab since this window last showed their workspace, and when their list
// last changed. Read from watched streams (which write nothing) while the People panel is open, and
// kept in memory only: the first list seen is the baseline, and showing their workspace takes its
// tabs as seen.
import { useEffect, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { RuntimeRpcResponse } from '../../../../shared/remote-runtime/rpc/runtime-rpc-envelope'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  parsePersonWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { toRuntimeWorktreeSelector } from '../rpc/targets/runtime-worktree-selector'

const seenByKey = new Map<PersonWorkspaceKey, ReadonlySet<string>>()
const freshKeys = new Set<PersonWorkspaceKey>()
const changedAtByKey = new Map<PersonWorkspaceKey, number>()
const listeners = new Set<() => void>()

export type TeammateTabChanges = {
  /** Those with a tab opened since this window last showed their workspace. */
  fresh: ReadonlySet<PersonWorkspaceKey>
  /** When each list last gained or lost a tab, as their host stamps it; absent from older hosts. */
  changedAt: ReadonlyMap<PersonWorkspaceKey, number>
}

/** What readers see: a fresh object per change, so a render keeps the one it read. */
let published: TeammateTabChanges = { fresh: new Set(), changedAt: new Map() }

function publish(): void {
  published = { fresh: new Set(freshKeys), changedAt: new Map(changedAtByKey) }
  for (const listener of listeners) {
    listener()
  }
}

function isViewed(key: PersonWorkspaceKey): boolean {
  return useAppStore.getState().activeWorktreeId === key
}

function observe(
  key: PersonWorkspaceKey,
  tabIds: ReadonlySet<string>,
  changedAt: number | undefined
): void {
  const seen = seenByKey.get(key)
  const looking = isViewed(key)
  if (!seen || looking) {
    seenByKey.set(key, tabIds)
  }
  const fresh = !looking && seen !== undefined && [...tabIds].some((id) => !seen.has(id))
  let changed = changedAt !== changedAtByKey.get(key)
  if (changedAt === undefined) {
    changedAtByKey.delete(key)
  } else {
    changedAtByKey.set(key, changedAt)
  }
  if (fresh !== freshKeys.has(key)) {
    changed = true
    if (fresh) {
      freshKeys.add(key)
    } else {
      freshKeys.delete(key)
    }
  }
  if (changed) {
    publish()
  }
}

/** Showing their workspace takes what is in it as seen; the view's own frames keep that current
 *  while it shows, whether or not the People panel is open to watch. */
export function noteTeammateWorkspaceShown(
  key: PersonWorkspaceKey,
  tabIds?: readonly string[]
): void {
  if (tabIds) {
    seenByKey.set(key, new Set(tabIds))
  }
  if (freshKeys.delete(key)) {
    publish()
  }
}

function watch(key: PersonWorkspaceKey): () => void {
  const ref = parsePersonWorkspaceKey(key)
  const home = homeOfPersonWorkspace(key)
  if (!ref || !home) {
    return () => {}
  }
  let stopped = false
  let handle: { unsubscribe: () => void } | null = null
  void window.api.runtime
    .subscribe(
      {
        method: 'session.tabs.subscribe',
        params: { worktree: toRuntimeWorktreeSelector(home), person: { accountId: ref.accountId } }
      },
      (response: RuntimeRpcResponse<unknown>) => {
        if (!response.ok) {
          return
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.subscribe streams tab frames and an end event; the IPC bridge is untyped.
        const event = response.result as Partial<RuntimeMobileSessionTabsResult> & { type?: string }
        if (!stopped && event.tabs && (event.type === 'snapshot' || event.type === 'updated')) {
          observe(key, new Set(event.tabs.map((tab) => tab.id)), event.tabListChangedAt)
        }
      }
    )
    .then(
      (next) => {
        if (stopped) {
          next.unsubscribe()
        } else {
          handle = next
        }
      },
      () => undefined
    )
  return () => {
    stopped = true
    handle?.unsubscribe()
  }
}

/** Watches these workspaces while mounted. */
export function useTeammateTabChanges(keys: readonly PersonWorkspaceKey[]): TeammateTabChanges {
  const joined = keys.join('\n')
  useEffect(() => {
    const stops = joined ? joined.split('\n').filter(isPersonWorkspaceKey).map(watch) : []
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [joined])
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => published
  )
}
