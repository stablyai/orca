import type { RuntimeMobileSessionTabsResult } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import type { RuntimeMobileSessionTerminalClientTab } from '../../../../../shared/remote-runtime/session-graph/runtime-mobile-session-tab-contracts'
import { hostSnapshotAffirmsWorktreeContents } from '../../../../../shared/remote-runtime/session-graph/host-session-snapshot-authority'

export type WebSessionTerminalHandleUpdate = {
  surfacePresent: boolean
  terminalHandle: string | null
  /** The published handle's process lifetime, when the host stamps one. */
  incarnationId?: string | null
}

type TerminalHandleSubscriber = {
  hostTabId: string
  leafId: string | null
  listener: (update: WebSessionTerminalHandleUpdate) => void
}

const subscribersBySession = new Map<string, Set<TerminalHandleSubscriber>>()
const pendingSnapshotBySession = new Map<
  string,
  {
    snapshot: RuntimeMobileSessionTabsResult
    eligibleSubscribers: Set<TerminalHandleSubscriber>
  }
>()

function sessionKey(environmentId: string, worktreeId: string): string {
  return `${environmentId}\u0000${worktreeId}`
}

// A null entry means the surface exists but has no ready mirrored handle.
type TerminalSurfaceIndex = Map<
  string,
  Map<string | null, RuntimeMobileSessionTerminalClientTab | null>
>

function indexTerminalSurfacesByHostTab(
  snapshot: RuntimeMobileSessionTabsResult
): TerminalSurfaceIndex {
  const surfacesByHostTab: TerminalSurfaceIndex = new Map()
  const add = (hostTabId: string, tab: RuntimeMobileSessionTerminalClientTab): void => {
    let byLeaf = surfacesByHostTab.get(hostTabId)
    if (!byLeaf) {
      byLeaf = new Map()
      surfacesByHostTab.set(hostTabId, byLeaf)
    }
    const ready = tab.parentTabId === hostTabId && tab.status === 'ready' ? tab : null
    // Subscribers without a leaf prefer the first active ready surface, then the first ready one.
    for (const key of [null, tab.leafId]) {
      const current = byLeaf.get(key)
      if (current === undefined || (ready && (!current || (ready.isActive && !current.isActive)))) {
        byLeaf.set(key, ready)
      }
    }
  }
  for (const tab of snapshot.tabs) {
    if (tab.type !== 'terminal') {
      continue
    }
    add(tab.id, tab)
    if (tab.parentTabId && tab.parentTabId !== tab.id) {
      add(tab.parentTabId, tab)
    }
  }
  return surfacesByHostTab
}

function resolveSubscriberUpdate(
  surfacesByHostTab: TerminalSurfaceIndex,
  subscriber: TerminalHandleSubscriber
): WebSessionTerminalHandleUpdate {
  const readySurface = surfacesByHostTab.get(subscriber.hostTabId)?.get(subscriber.leafId || null)
  return {
    surfacePresent: readySurface !== undefined,
    terminalHandle: readySurface?.terminal ?? null,
    ...(readySurface?.incarnationId ? { incarnationId: readySurface.incarnationId } : {})
  }
}

export function subscribeAcceptedWebSessionTerminalHandle(
  args: {
    environmentId: string
    worktreeId: string
    hostTabId: string
    leafId?: string | null
  },
  listener: (update: WebSessionTerminalHandleUpdate) => void
): () => void {
  const key = sessionKey(args.environmentId, args.worktreeId)
  const subscribers = subscribersBySession.get(key) ?? new Set<TerminalHandleSubscriber>()
  const subscriber: TerminalHandleSubscriber = {
    hostTabId: args.hostTabId,
    leafId: args.leafId ?? null,
    listener
  }
  subscribers.add(subscriber)
  subscribersBySession.set(key, subscribers)
  return () => {
    subscribers.delete(subscriber)
    if (subscribers.size === 0) {
      subscribersBySession.delete(key)
    }
  }
}

export function queueAcceptedWebSessionTerminalSnapshot(
  snapshot: RuntimeMobileSessionTabsResult,
  environmentId: string
): void {
  // Why: a frame the host synthesized before publishing says nothing about any surface.
  if (subscribersBySession.size === 0 || !hostSnapshotAffirmsWorktreeContents(snapshot)) {
    return
  }
  const key = sessionKey(environmentId, snapshot.worktree)
  const subscribers = subscribersBySession.get(key)
  if (!subscribers || subscribers.size === 0) {
    return
  }
  const pendingSnapshot = {
    snapshot,
    eligibleSubscribers: new Set(subscribers)
  }
  pendingSnapshotBySession.set(key, pendingSnapshot)
  // Coalesce updater-time snapshots in a microtask so transport callbacks see committed state and newest facts.
  queueMicrotask(() => {
    if (pendingSnapshotBySession.get(key) !== pendingSnapshot) {
      return
    }
    pendingSnapshotBySession.delete(key)
    const currentSubscribers = subscribersBySession.get(key)
    if (!currentSubscribers) {
      return
    }
    const surfacesByHostTab = indexTerminalSurfacesByHostTab(pendingSnapshot.snapshot)
    for (const subscriber of pendingSnapshot.eligibleSubscribers) {
      if (currentSubscribers.has(subscriber)) {
        subscriber.listener(resolveSubscriberUpdate(surfacesByHostTab, subscriber))
      }
    }
  })
}
