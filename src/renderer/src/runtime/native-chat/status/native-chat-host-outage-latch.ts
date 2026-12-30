import { subscribeRuntimeHostConnectionState } from '@/store/slices/runtime-status/views/use-runtime-status-view'
import type { RuntimeHostConnectionState } from '../../../../../shared/remote-runtime/host-status/runtime-host-connection-state'

/** `stopped`: a WSL host's distro stopped; only an explicit Start boots it. */
export type NativeChatHostOutageKind = 'reconnecting' | 'offline' | 'stopped'

export type NativeChatHostOutage = {
  kind: NativeChatHostOutageKind
  environmentId: string
  hostLabel: string
  /** Auth/protocol refusals would also reject reconnection. */
  canReconnect: boolean
}

/** Suppress brief reconnect blips; show offline hosts immediately. */
export const NATIVE_CHAT_HOST_RECONNECTING_GRACE_MS = 2_000

export function nativeChatHostOutageKind(
  state: RuntimeHostConnectionState
): NativeChatHostOutageKind | null {
  // A closed workspace window still answers requests that do not need that window.
  switch (state) {
    case 'connected':
    case 'workspace-window-closed':
      return null
    // These states have no automatic transport recovery.
    case 'disconnected':
      return 'offline'
    // runtime-unavailable also precedes the probe on every recovery.
    case 'checking':
    case 'reconnecting':
    case 'runtime-unavailable':
      return 'reconnecting'
  }
}

type EarnedOutage = { environmentId: string; kind: NativeChatHostOutageKind } | null

export type NativeChatHostOutageLatch = ReturnType<typeof createNativeChatHostOutageLatch>

export function createNativeChatHostOutageLatch() {
  let earned: EarnedOutage = null
  const listeners = new Set<() => void>()
  const publish = (next: EarnedOutage) => {
    if (earned?.environmentId === next?.environmentId && earned?.kind === next?.kind) {
      return
    }
    earned = next
    for (const listener of listeners) {
      listener()
    }
  }
  return {
    read: () => earned,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    track: (environmentId: string) => {
      let awaitingAnswer = false
      let awaitingConnection = false
      let timer: ReturnType<typeof setTimeout> | undefined
      const unsubscribe = subscribeRuntimeHostConnectionState(environmentId, (state) => {
        const kind = nativeChatHostOutageKind(state)
        if (kind === null) {
          const recovered = awaitingAnswer || (awaitingConnection && state === 'connected')
          awaitingAnswer = false
          if (state === 'connected') {
            awaitingConnection = false
          }
          clearTimeout(timer)
          timer = undefined
          publish(null)
          if (recovered && typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('orca:chat-host-recovered', { detail: environmentId })
            )
          }
          return
        }
        if (kind === 'offline') {
          publish({ environmentId, kind: 'offline' })
        }
        awaitingAnswer = true
        awaitingConnection = true
        if (timer === undefined) {
          timer = setTimeout(() => {
            if (!earned) {
              publish({ environmentId, kind: 'reconnecting' })
            }
          }, NATIVE_CHAT_HOST_RECONNECTING_GRACE_MS)
        }
      })
      return () => {
        unsubscribe()
        clearTimeout(timer)
        publish(null)
      }
    }
  }
}

type SharedHostOutageEntry = {
  latch: NativeChatHostOutageLatch
  refs: number
  stop: () => void
}

const sharedHostOutages = new Map<string, SharedHostOutageEntry>()

function acquireSharedHostOutage(environmentId: string): {
  entry: SharedHostOutageEntry
  release: () => void
} {
  let entry = sharedHostOutages.get(environmentId)
  if (!entry) {
    const latch = createNativeChatHostOutageLatch()
    entry = { latch, refs: 0, stop: latch.track(environmentId) }
    sharedHostOutages.set(environmentId, entry)
  }
  entry.refs += 1
  const acquired = entry
  let released = false
  return {
    entry: acquired,
    release: () => {
      if (released) {
        return
      }
      released = true
      acquired.refs -= 1
      if (acquired.refs === 0 && sharedHostOutages.get(environmentId) === acquired) {
        sharedHostOutages.delete(environmentId)
        acquired.stop()
      }
    }
  }
}

/** Share one host-outage subscription and grace timer across all mounted chats on a host. */
export function retainNativeChatHostOutage(environmentId: string): () => void {
  return acquireSharedHostOutage(environmentId).release
}

export function subscribeNativeChatHostOutage(
  environmentId: string,
  listener: () => void
): () => void {
  const { entry, release } = acquireSharedHostOutage(environmentId)
  const unsubscribe = entry.latch.subscribe(listener)
  return () => {
    unsubscribe()
    release()
  }
}

export function readNativeChatHostOutage(environmentId: string | null): EarnedOutage {
  return environmentId === null
    ? null
    : (sharedHostOutages.get(environmentId)?.latch.read() ?? null)
}
