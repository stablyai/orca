import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isBlankBrowserUrl } from './browser-url'

type Args = {
  client: RpcClient | null
  pageId: string | null
  tabUrl: string
  resumeUrl: string | undefined
  // Resolves true once the host tab settled on the address.
  navigateTo: (url: string) => Promise<boolean>
  onResumed: (() => void) | undefined
}

/**
 * Sends the host tab to the page the user left the phone-drawn tab on, and keeps that handoff until the host tab
 * takes it: a tab without a page yet, or a request that was refused or cut off, tries again when it can.
 */
export function useBrowserResumeHandoff({
  client,
  pageId,
  tabUrl,
  resumeUrl,
  navigateTo,
  onResumed
}: Args): void {
  const [reconnects, setReconnects] = useState(0)
  const inFlight = useRef<string | null>(null)
  const onResumedRef = useRef(onResumed)
  onResumedRef.current = onResumed

  useEffect(() => {
    if (!resumeUrl || !client) {
      return
    }
    return client.onStateChange((state) => {
      if (state === 'connected') {
        setReconnects((current) => current + 1)
      }
    })
  }, [client, resumeUrl])

  useEffect(() => {
    if (!resumeUrl) {
      return
    }
    // The host tab already shows it, which also settles a request whose answer was lost on the way back.
    if (resumeUrl === tabUrl || isBlankBrowserUrl(resumeUrl)) {
      onResumedRef.current?.()
      return
    }
    if (!pageId || inFlight.current === resumeUrl) {
      return
    }
    inFlight.current = resumeUrl
    void navigateTo(resumeUrl).then((adopted) => {
      if (inFlight.current === resumeUrl) {
        inFlight.current = null
      }
      if (adopted) {
        onResumedRef.current?.()
      }
    })
  }, [navigateTo, pageId, reconnects, resumeUrl, tabUrl])
}
