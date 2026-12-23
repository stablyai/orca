import { useCallback, useEffect, useRef, useSyncExternalStore } from 'react'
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
  useEffect(() => {
    if (!resumeUrl) {
      settledFrom.current = null
      return
    }
    if (settledFrom.current?.resumeUrl !== resumeUrl) {
      settledFrom.current = { resumeUrl, hostUrl }
    }
    const from = settledFrom.current.hostUrl
    const hostMoved = hostUrl !== from && !isBlankBrowserUrl(from)
    if (hostUrl === resumeUrl || isBlankBrowserUrl(resumeUrl) || hostMoved) {
      latest.current.onResumed?.()
    }
  }, [hostUrl, resumeUrl])

  useEffect(() => {
    if (
      !resumeUrl ||
      !connected ||
      !pageId ||
      isBlankBrowserUrl(resumeUrl) ||
      latest.current.hostUrl === resumeUrl
    ) {
      return
    }
    let current = true
    void latest.current.navigateTo(resumeUrl).then((outcome) => {
      if (current && outcome === 'answered') {
        latest.current.onResumed?.()
      }
    })
    return () => {
      current = false
    }
  }, [client, connected, pageId, resumeUrl])
}
