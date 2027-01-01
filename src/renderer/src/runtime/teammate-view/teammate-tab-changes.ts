// Whether a teammate opened a tab since this window last showed their workspace, and when their list
// last changed. Read from watched streams (which write nothing) while the People panel is open, and
// kept in memory only: the first list seen is the baseline, and showing their workspace takes its
// tabs as seen.
import { useEffect, useSyncExternalStore } from 'react'
import { useAppStore } from '@/store'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { subscribeRuntimeHostContactRegained } from '../hosts/connections/runtime-host-contact-regained'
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
import { createListenerSet } from '../../../../shared/collections/listener-set'

const WATCH_RETRY_MS = 2_000
const seenByKey = new Map<PersonWorkspaceKey, ReadonlySet<string>>()
const freshKeys = new Set<PersonWorkspaceKey>()
const changedAtByKey = new Map<PersonWorkspaceKey, number>()
const listeners = createListenerSet()
const LOCAL: RuntimeClientTarget = { kind: 'local' }

type TeammateTabChanges = {
  /** Those with a tab opened since this window last showed their workspace. */
  fresh: ReadonlySet<PersonWorkspaceKey>
  /** When each list last gained or lost a tab, as their host stamps it; absent from older hosts. */
  changedAt: ReadonlyMap<PersonWorkspaceKey, number>
}

/** What readers see: a fresh object per change, so a render keeps the one it read. */
const NO_CHANGES: TeammateTabChanges = { fresh: new Set(), changedAt: new Map() }
let published = NO_CHANGES

function publish(): void {
  published = { fresh: new Set(freshKeys), changedAt: new Map(changedAtByKey) }
  listeners.notify()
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

/** Watches one person's list on the agent's host: this computer's own, or a shared agent's. */
function watch(key: PersonWorkspaceKey, target: RuntimeClientTarget): () => void {
  const ref = parsePersonWorkspaceKey(key)
  const home = homeOfPersonWorkspace(key)
  if (!ref || !home) {
    return () => {}
  }
  const params = {
    worktree: toRuntimeWorktreeSelector(home),
    person: ref.accountId === OWNER_VIEW_ACCOUNT ? 'owner' : { accountId: ref.accountId }
  }
  let generation = 0
  let retry: ReturnType<typeof setTimeout> | undefined
  let canRetry = true
  let waiting = false
  let handle: { unsubscribe: () => void } | undefined

  // A port reset and the host's return can both follow the same close. Try once per loss.
  function schedule(): void {
    if (!retry && waiting && canRetry) {
      retry = setTimeout(() => {
        retry = undefined
        canRetry = false
        open()
      }, WATCH_RETRY_MS)
    }
  }

  function open(): void {
    const current = ++generation
    let firstFrameAt: number | undefined
    waiting = false
    function ended(): void {
      if (current !== generation) {
        return
      }
      generation++
      // A replay followed immediately by another end must not sustain a retry loop.
      if (firstFrameAt !== undefined && performance.now() - firstFrameAt >= WATCH_RETRY_MS) {
        canRetry = true
      }
      waiting = true
      handle?.unsubscribe()
      handle = undefined
      schedule()
    }
    void subscribeRuntimeRpc(target, 'session.tabs.subscribe', params, {
      onEvent: (result) => {
        if (current !== generation) {
          return
        }
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: session.tabs.subscribe streams tab frames and an end event; the IPC bridge is untyped.
        const event = result as Partial<RuntimeMobileSessionTabsResult> & { type?: string }
        if (event.type === 'end') {
          ended()
        } else if (event.tabs && (event.type === 'snapshot' || event.type === 'updated')) {
          firstFrameAt ??= performance.now()
          observe(key, new Set(event.tabs.map((tab) => tab.id)), event.tabListChangedAt)
        }
      },
      onTransportError: () => {},
      onError: ended,
      onClose: ended
    }).then((next) => {
      if (current !== generation) {
        next.unsubscribe()
      } else {
        handle = next
      }
    }, ended)
  }

  function restored(): void {
    canRetry = true
    schedule()
  }
  const stopContact =
    target.kind === 'environment'
      ? subscribeRuntimeHostContactRegained(target.environmentId, restored)
      : undefined
  const stopPort = window.api.pty?.onDeliveryReset?.(restored)
  open()
  return () => {
    generation++
    clearTimeout(retry)
    stopContact?.()
    stopPort?.()
    handle?.unsubscribe()
  }
}

/** Watches these workspaces while mounted; watching none says nothing of what was seen before. */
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
  return useSyncExternalStore(listeners.subscribe, () => (joined ? published : NO_CHANGES))
}
