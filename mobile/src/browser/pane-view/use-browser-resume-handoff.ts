import { useEffect, useRef, useState } from 'react'
import type { RpcClient } from '../../transport/rpc/rpc-client-contract'
import { isBlankBrowserUrl } from './browser-url'

/** One handoff: a pane acknowledges the instance it delivered, never a newer one that replaced it. */
export type BrowserResumeHandoff = { readonly url: string }

type Args = {
  client: RpcClient | null
  pageId: string | null
  tabUrl: string
  handoff: BrowserResumeHandoff | undefined
  // Resolves true once the host tab settled on the address.
  navigateTo: (url: string) => Promise<boolean>
  onResumed: ((handoff: BrowserResumeHandoff) => void) | undefined
}

/**
 * Sends the host tab to the page the user left the phone-drawn tab on, and keeps that handoff until the host tab
 * takes it: a tab without a page yet, or a request that was refused or cut off, tries again on reconnect.
 * Once the tab moves after a send, the host acted (a redirect, or a later navigation), so it never sends again.
 */
export function useBrowserResumeHandoff({
  client,
  pageId,
  tabUrl,
  handoff,
  navigateTo,
  onResumed
}: Args): void {
  const [reconnects, setReconnects] = useState(0)
  const inFlight = useRef<BrowserResumeHandoff | null>(null)
  const sent = useRef<{ handoff: BrowserResumeHandoff; fromUrl: string } | null>(null)
  const onResumedRef = useRef(onResumed)
  onResumedRef.current = onResumed

  useEffect(() => {
    if (!handoff || !client) {
      return
    }
    return client.onStateChange((state) => {
      if (state === 'connected') {
        setReconnects((current) => current + 1)
      }
    })
  }, [client, handoff])

  useEffect(() => {
    if (!handoff) {
      return
    }
    // The host tab already shows it, which also settles a request whose answer was lost on the way back.
    if (handoff.url === tabUrl || isBlankBrowserUrl(handoff.url)) {
      onResumedRef.current?.(handoff)
      return
    }
    // Only a request that can reach the wire counts as sent; a reconnect reruns this.
    if (!pageId || !client || client.getState() !== 'connected' || inFlight.current === handoff) {
      return
    }
    if (sent.current?.handoff === handoff && sent.current.fromUrl !== tabUrl) {
      onResumedRef.current?.(handoff)
      return
    }
    inFlight.current = handoff
    sent.current = { handoff, fromUrl: tabUrl }
    void navigateTo(handoff.url).then((adopted) => {
      if (inFlight.current === handoff) {
        inFlight.current = null
      }
      if (adopted) {
        onResumedRef.current?.(handoff)
      }
    })
  }, [client, handoff, navigateTo, pageId, reconnects, tabUrl])
}
