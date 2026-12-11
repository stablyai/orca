// Whether a teammate opened a tab since this window last showed their workspace, and when their list
// last changed. Read from watched streams (which write nothing) while the People panel is open, and
// kept in memory only: the first list seen is the baseline, and showing their workspace takes its
// tabs as seen.
import { useEffect, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeRuntimeRpc } from '../rpc/subscriptions/runtime-rpc-subscribe'
import type { RuntimeMobileSessionTabsResult } from '../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  homeOfPersonWorkspace,
  isPersonWorkspaceKey,
  OWNER_VIEW_ACCOUNT,
  parsePersonWorkspaceKey,
  type PersonWorkspaceKey
} from '../../../../shared/workspace/identity/person-workspace-key'
import { toRuntimeWorktreeSelector } from '../rpc/targets/runtime-worktree-selector'

const MAX_TEAMMATE_TAB_CHANGE_KEYS = 256
const seenByKey = new Map<PersonWorkspaceKey, ReadonlySet<string>>()
const freshKeys = new Set<PersonWorkspaceKey>()
const changedAtByKey = new Map<PersonWorkspaceKey, number>()

function setBoundedMapEntry<K, V>(map: Map<K, V>, key: K, value: V): void {
  map.delete(key)
  map.set(key, value)
  if (map.size > MAX_TEAMMATE_TAB_CHANGE_KEYS) {
    const oldest = map.keys().next().value
    if (oldest !== undefined) {
      map.delete(oldest)
    }
  }
}
const listeners = new Set<() => void>()
const LOCAL: RuntimeClientTarget = { kind: 'local' }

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
    setBoundedMapEntry(seenByKey, key, tabIds)
  }
  const fresh = !looking && seen !== undefined && [...tabIds].some((id) => !seen.has(id))
  let changed = changedAt !== changedAtByKey.get(key)
  if (changedAt === undefined) {
    changedAtByKey.delete(key)
  } else {
    setBoundedMapEntry(changedAtByKey, key, changedAt)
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
    setBoundedMapEntry(seenByKey, key, new Set(tabIds))
  }
  if (freshKeys.delete(key)) {
    publish()
  }
}

/** Watches one person's list on the agent's host: this computer's own, or a shared agent's. */
function watch(key: PersonWorkspaceKey, target: RuntimeClientTarget): () => void {
  const ref = parsePersonWorkspaceKey(key)
  const home = homeOfPersonWorkspace(key)
  if (!ref || !home) {
    return () => {}
  }
  let stopped = false
  let handle: { unsubscribe: () => void } | null = null
  void subscribeRuntimeRpc(
    target,
    'session.tabs.subscribe',
    {
      worktree: toRuntimeWorktreeSelector(home),
      // The owner's own list is the host's, named as such.
      person: ref.accountId === OWNER_VIEW_ACCOUNT ? 'owner' : { accountId: ref.accountId }
    },
    {
      onEvent: (result) => {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.subscribe streams tab frames and an end event; the IPC bridge is untyped.
        const event = result as Partial<RuntimeMobileSessionTabsResult> & { type?: string }
        if (!stopped && event.tabs && (event.type === 'snapshot' || event.type === 'updated')) {
          observe(key, new Set(event.tabs.map((tab) => tab.id)), event.tabListChangedAt)
        }
      },
      onError: () => undefined,
      onClose: () => undefined
    }
  ).then(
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
export function useTeammateTabChanges(
  keys: readonly PersonWorkspaceKey[],
  target: RuntimeClientTarget
): TeammateTabChanges {
  const joined = keys.join('\n')
  const host = target.kind === 'local' ? null : target.environmentId
  useEffect(() => {
    const on: RuntimeClientTarget = host ? { kind: 'environment', environmentId: host } : LOCAL
    const stops = joined
      ? joined
          .split('\n')
          .filter(isPersonWorkspaceKey)
          .map((key) => watch(key, on))
      : []
    return () => {
      for (const stop of stops) {
        stop()
      }
    }
  }, [joined, host])
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => published
  )
}
