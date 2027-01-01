// Share one availability stream per client lifetime because mobile cannot end individual host subscriptions.

import { useCallback, useSyncExternalStore } from 'react'
import {
  AGENT_SESSION_AVAILABILITY_METHOD,
  decodeAgentSessionAvailabilityFrame,
  decodeAgentSessionAvailabilityRevision,
  type AgentSessionAgentAvailability
} from '#shared/agent-session/agent-discovery/agent-session-agent-availability'
import { isMobileMethodUnavailableError } from '../../../transport/rpc/mobile-method-unavailable'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

type MobileStructuredAgentAvailability =
  | { state: 'pending' | 'unavailable' }
  | {
      state: 'received'
      byAgent: ReadonlyMap<string, AgentSessionAgentAvailability>
      revision?: number
    }

type MobileStructuredAgentAvailabilityFeed = {
  subscribe: (listener: () => void) => () => void
  getSnapshot: () => MobileStructuredAgentAvailability
  canReopen: () => boolean
}

const PENDING: MobileStructuredAgentAvailability = { state: 'pending' }
const UNAVAILABLE: MobileStructuredAgentAvailability = { state: 'unavailable' }
const FIRST_FRAME_TIMEOUT_MS = 5_000
const NOOP = (): void => {}

const feeds = new WeakMap<RpcClient, MobileStructuredAgentAvailabilityFeed>()

function isStreamEnd(value: unknown): boolean {
  return typeof value === 'object' && value !== null && 'type' in value && value.type === 'end'
}

function streamRefusal(value: unknown): { code?: string; message?: string } | null {
  if (typeof value !== 'object' || value === null || !('type' in value) || value.type !== 'error') {
    return null
  }
  const error = 'error' in value && typeof value.error === 'object' ? value.error : null
  const code = error && 'code' in error && typeof error.code === 'string' ? error.code : undefined
  const message =
    'message' in value && typeof value.message === 'string'
      ? value.message
      : error && 'message' in error && typeof error.message === 'string'
        ? error.message
        : undefined
  return { ...(code !== undefined ? { code } : {}), ...(message !== undefined ? { message } : {}) }
}

function createFeed(client: RpcClient): MobileStructuredAgentAvailabilityFeed {
  let snapshot: MobileStructuredAgentAvailability = PENDING
  // `unavailable`: the host refused the method to phones; asked again only on a new connection.
  let stream: 'closed' | 'open' | 'unavailable' = 'closed'
  // Release ended streams so the client cannot replay them into later sessions.
  let releaseStream: () => void = NOOP
  let openAttempt = 0
  let firstFrameTimer: ReturnType<typeof setTimeout> | null = null
  const clearFirstFrameTimer = (): void => {
    if (firstFrameTimer !== null) {
      clearTimeout(firstFrameTimer)
      firstFrameTimer = null
    }
  }
  const release = (): void => {
    clearFirstFrameTimer()
    const pending = releaseStream
    releaseStream = NOOP
    pending()
  }
  const listeners = new Set<() => void>()
  const setSnapshot = (next: MobileStructuredAgentAvailability): void => {
    if (next === snapshot) {
      return
    }
    snapshot = next
    for (const listener of listeners) {
      listener()
    }
  }
  const markUnavailable = (): void => {
    clearFirstFrameTimer()
    setSnapshot(stream === 'closed' && listeners.size === 0 ? PENDING : UNAVAILABLE)
  }
  const markPendingUnavailable = (): void => {
    clearFirstFrameTimer()
    if (snapshot.state === 'pending') {
      setSnapshot(UNAVAILABLE)
    }
  }
  const armFirstFrameTimer = (): void => {
    if (snapshot.state !== 'pending' || firstFrameTimer !== null || listeners.size === 0) {
      return
    }
    firstFrameTimer = setTimeout(() => {
      firstFrameTimer = null
      markPendingUnavailable()
    }, FIRST_FRAME_TIMEOUT_MS)
  }
  const onFrame = (raw: unknown): void => {
    const byAgent = decodeAgentSessionAvailabilityFrame(raw)
    if (byAgent) {
      clearFirstFrameTimer()
      const revision = decodeAgentSessionAvailabilityRevision(raw)
      setSnapshot({
        state: 'received',
        byAgent,
        ...(revision !== undefined ? { revision } : {})
      })
      return
    }
    if (isStreamEnd(raw)) {
      release()
      stream = 'closed'
      markUnavailable()
      return
    }
    const refusal = streamRefusal(raw)
    if (refusal) {
      release()
      // A host with the feed but from before phones could read it answers `forbidden`.
      stream = isMobileMethodUnavailableError(refusal.code, refusal.message)
        ? 'unavailable'
        : 'closed'
      markUnavailable()
    }
  }
  const open = (): void => {
    if (stream !== 'closed' || listeners.size === 0) {
      return
    }
    const attempt = ++openAttempt
    stream = 'open'
    if (snapshot === UNAVAILABLE) {
      setSnapshot(PENDING)
    }
    if (stream !== 'open' || openAttempt !== attempt) {
      return
    }
    if (listeners.size === 0) {
      stream = 'closed'
      return
    }
    let dispose: () => void
    try {
      dispose = client.subscribe(AGENT_SESSION_AVAILABILITY_METHOD, {}, onFrame)
    } catch {
      if (openAttempt === attempt) {
        stream = 'closed'
        markPendingUnavailable()
      }
      return
    }
    // A stream that ended inside `subscribe` is released at once.
    if (stream === 'open' && openAttempt === attempt) {
      releaseStream = dispose
      armFirstFrameTimer()
    } else {
      dispose()
    }
  }
  client.onStateChange((state) => {
    if (state === 'connected') {
      open()
      if (stream === 'open') {
        armFirstFrameTimer()
      }
      return
    }
    clearFirstFrameTimer()
    // The next connection may reach an updated host, so a refusal holds for one connection only.
    if (stream === 'unavailable') {
      stream = 'closed'
      if (listeners.size === 0 && snapshot === UNAVAILABLE) {
        snapshot = PENDING
      }
    }
  })
  return {
    subscribe: (listener) => {
      listeners.add(listener)
      open()
      if (stream === 'open') {
        armFirstFrameTimer()
      }
      return () => {
        listeners.delete(listener)
        if (listeners.size === 0) {
          clearFirstFrameTimer()
          // Reset transient end/refusal before next open so reopening does not flash empty before subscribe runs.
          if (stream === 'closed' && snapshot === UNAVAILABLE) {
            snapshot = PENDING
          }
        }
      }
    },
    getSnapshot: () => snapshot,
    canReopen: () => stream === 'closed'
  }
}

export function mobileStructuredAgentAvailabilityFeed(
  client: RpcClient
): MobileStructuredAgentAvailabilityFeed {
  let feed = feeds.get(client)
  if (!feed) {
    feed = createFeed(client)
    feeds.set(client, feed)
  }
  return feed
}

export function useMobileStructuredAgentAvailability(
  client: RpcClient | null,
  enabled: boolean
): MobileStructuredAgentAvailability {
  const feed = enabled && client ? mobileStructuredAgentAvailabilityFeed(client) : null
  const subscribe = useCallback(
    (listener: () => void) => (feed ? feed.subscribe(listener) : NOOP),
    [feed]
  )
  const getSnapshot = useCallback(() => (feed ? feed.getSnapshot() : UNAVAILABLE), [feed])
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
