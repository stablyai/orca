import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react'
import type { RpcClient } from '../transport/rpc/rpc-client-contract'
import { isRpcDeliveryUnknown } from '../transport/rpc/rpc-delivery-ambiguity'
import { RpcRefusedError } from '../transport/rpc/rpc-refused-error'
import { RpcIncompatibleReplyError } from '../transport/rpc/rpc-incompatible-reply-error'
import { isBlankBrowserUrl } from './pane-view/browser-url'

// unsent: the request never reached the host, so sending it again is safe.
export type BrowserNavigationOutcome = 'answered' | 'unsent'

/** Whether a failed navigation may have reached the host; one that did must not be sent again. */
export function failedNavigationOutcome(error: unknown): BrowserNavigationOutcome {
  return error instanceof RpcRefusedError ||
    error instanceof RpcIncompatibleReplyError ||
    isRpcDeliveryUnknown(error)
    ? 'answered'
    : 'unsent'
}

/** One handoff of a phone-drawn page to the host. The surface owns it, because the streamed pane remounts around it. */
export type DrawnPageHandoff = {
  readonly url: string
  progress: {
    // The host's address when the handoff started. The host's page moving away from it ends the handoff.
    from: string | null
    // The request that is out, so a pane that remounts waits for it instead of sending another.
    request: Promise<BrowserNavigationOutcome> | null
    // Set at once, because the surface drops the handoff only on its next render.
    over: boolean
  }
}

/** The surface's current handoff. An answer ends only the handoff it belongs to, never a newer one. */
export function useDrawnPageHandoff(onEnded: (url: string) => void): {
  handoff: DrawnPageHandoff | null
  handOver: (url: string | null) => void
  endHandoff: (ended: DrawnPageHandoff) => void
} {
  const [handoff, setHandoff] = useState<DrawnPageHandoff | null>(null)
  // Read by answers, which can arrive between renders or after them.
  const current = useRef<DrawnPageHandoff | null>(null)
  const handOver = useCallback((url: string | null) => {
    if (url === null) {
      current.current = null
    } else if (current.current?.url !== url) {
      current.current = { url, progress: { from: null, request: null, over: false } }
    }
    setHandoff(current.current)
  }, [])
  const endHandoff = useCallback(
    (ended: DrawnPageHandoff) => {
      if (current.current === ended) {
        current.current = null
        setHandoff(null)
        onEnded(ended.url)
      }
    },
    [onEnded]
  )
  return { handoff, handOver, endHandoff }
}

/**
 * Sends the host's page to where the user left the phone-drawn tab. The address is kept until the host has the request,
 * so a connection that drops during the handoff picks it up again when it returns. The host's page moving first ends it.
 */
export function useResumedDrawnPage(args: {
  client: RpcClient | null
  pageId: string | null
  hostUrl: string
  handoff: DrawnPageHandoff | null
  onResumed: ((ended: DrawnPageHandoff) => void) | undefined
  navigateTo: (url: string) => Promise<BrowserNavigationOutcome>
}): void {
  const { client, pageId, hostUrl, handoff } = args
  const latest = useRef(args)
  useEffect(() => {
    latest.current = args
  })
  const subscribe = useCallback(
    (onChange: () => void) => client?.onStateChange(onChange) ?? (() => {}),
    [client]
  )
  const connected = useSyncExternalStore(subscribe, () => client?.getState() === 'connected')

  useEffect(() => {
    if (!handoff) {
      return
    }
    const { url, progress } = handoff
    progress.from ??= hostUrl
    const hostMoved = hostUrl !== progress.from && !isBlankBrowserUrl(progress.from)
    if (hostUrl === url || isBlankBrowserUrl(url) || hostMoved) {
      progress.over = true
      latest.current.onResumed?.(handoff)
    }
  }, [handoff, hostUrl])

  // Counts connections, so a request that never left is sent once per connection instead of in a loop.
  const connection = useRef(0)
  useEffect(() => {
    if (connected) {
      connection.current += 1
    }
  }, [client, connected, pageId])

  // One request at a time, and its answer counts even after the connection dropped or the pane remounted: a request the
  // host may have acted on must not go out again.
  const waitingFor = useRef<DrawnPageHandoff | null>(null)
  const [settled, setSettled] = useState(0)
  useEffect(() => {
    if (!handoff || !connected || !pageId || waitingFor.current || handoff.progress.over) {
      return
    }
    const { url, progress } = handoff
    // Null when an earlier pane sent it. If that request never left, this pane sends it.
    const sentOn = progress.request ? null : connection.current
    const request = progress.request ?? latest.current.navigateTo(url)
    progress.request = request
    waitingFor.current = handoff
    void request.then((outcome) => {
      waitingFor.current = null
      if (progress.request === request) {
        progress.request = null
      }
      if (outcome === 'answered') {
        progress.over = true
        latest.current.onResumed?.(handoff)
      }
      if (latest.current.handoff !== handoff || connection.current !== sentOn) {
        // Another address came in, or the connection returned, while this request was out.
        setSettled((count) => count + 1)
      }
    })
  }, [client, connected, handoff, pageId, settled])
}
