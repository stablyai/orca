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

/**
 * Sends the host's page to where the user left the phone-drawn tab. The address is kept until the host has the request,
 * so a connection that drops during the handoff picks it up again when it returns. The host's page moving first ends it.
 */
export function useResumedDrawnPage(args: {
  client: RpcClient | null
  pageId: string | null
  hostUrl: string
  resumeUrl: string | undefined
  onResumed: (() => void) | undefined
  navigateTo: (url: string) => Promise<BrowserNavigationOutcome>
}): void {
  const { client, pageId, hostUrl, resumeUrl } = args
  const latest = useRef(args)
  useEffect(() => {
    latest.current = args
  })
  const subscribe = useCallback(
    (onChange: () => void) => client?.onStateChange(onChange) ?? (() => {}),
    [client]
  )
  const connected = useSyncExternalStore(subscribe, () => client?.getState() === 'connected')

  const settledFrom = useRef<{ resumeUrl: string; hostUrl: string } | null>(null)
  // Set at once, because the parent clears resumeUrl only on its next render.
  const over = useRef(false)
  useEffect(() => {
    if (!resumeUrl) {
      settledFrom.current = null
      over.current = false
      return
    }
    if (settledFrom.current?.resumeUrl !== resumeUrl) {
      settledFrom.current = { resumeUrl, hostUrl }
      over.current = false
    }
    const from = settledFrom.current.hostUrl
    const hostMoved = hostUrl !== from && !isBlankBrowserUrl(from)
    if (hostUrl === resumeUrl || isBlankBrowserUrl(resumeUrl) || hostMoved) {
      over.current = true
      latest.current.onResumed?.()
    }
  }, [hostUrl, resumeUrl])

  // Counts connections, so a request that never left is sent once per connection instead of in a loop.
  const connection = useRef(0)
  useEffect(() => {
    if (connected) {
      connection.current += 1
    }
  }, [client, connected, pageId])

  // One request at a time, and its answer counts even after the connection dropped: a request the host may have acted on
  // must not go out again when the connection returns.
  const inFlight = useRef(false)
  const [settled, setSettled] = useState(0)
  useEffect(() => {
    if (!resumeUrl || !connected || !pageId || inFlight.current || over.current) {
      return
    }
    inFlight.current = true
    const sentOn = connection.current
    void latest.current.navigateTo(resumeUrl).then((outcome) => {
      inFlight.current = false
      const now = latest.current
      if (now.resumeUrl === resumeUrl && outcome === 'answered') {
        now.onResumed?.()
      } else if (now.resumeUrl !== resumeUrl || connection.current !== sentOn) {
        // Another address came in, or the connection returned, while this request was out.
        setSettled((count) => count + 1)
      }
    })
  }, [client, connected, pageId, resumeUrl, settled])
}
