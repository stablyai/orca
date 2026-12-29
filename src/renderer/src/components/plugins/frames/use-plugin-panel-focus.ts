import { useEffect, useLayoutEffect, useSyncExternalStore, type RefObject } from 'react'
import {
  currentPluginPanelFocusRequest,
  mayFocusPluginPanel,
  settlePluginPanelFocus,
  subscribePluginPanelFocusRequest,
  type PluginPanelFocusRequest
} from '@/lib/plugins/panels/plugin-panel-focus-request'
import type { PluginFrameElement } from './plugin-frame-element'

/** An open menu hides the rest of the window from assistive tech, and owns the keyboard. */
const COVERED_SELECTOR = '[aria-hidden="true"], [inert]'

function usePluginPanelFocusRequest(): PluginPanelFocusRequest | null {
  return useSyncExternalStore(subscribePluginPanelFocusRequest, currentPluginPanelFocusRequest)
}

/** For the sidebar: `shownTabKey` is the opted-in panel it shows, or null. */
export function useSettlePluginPanelFocus(shownTabKey: string | null): void {
  const request = usePluginPanelFocusRequest()
  // Why layout: it must run before the panel's own effect below.
  useLayoutEffect(() => {
    if (request) {
      settlePluginPanelFocus(shownTabKey)
    }
  }, [request, shownTabKey])
  useLayoutEffect(() => () => settlePluginPanelFocus(null), [])
}

/** Gives the panel's page the keyboard once the user has shown it and it is ready. */
export function usePluginPanelFocus({
  tabKey,
  frameRef,
  ready
}: {
  tabKey: string
  frameRef: RefObject<PluginFrameElement | null>
  ready: boolean
}): void {
  const request = usePluginPanelFocusRequest()
  useEffect(() => {
    const frame = frameRef.current
    if (!ready || !frame || request?.tabKey !== tabKey) {
      return
    }
    const observer = new MutationObserver(focusFrame)
    function focusFrame(): void {
      observer.disconnect()
      if (!request || !frame || !mayFocusPluginPanel(request, frame)) {
        request?.end()
        return
      }
      const cover = frame.closest(COVERED_SELECTOR)
      if (cover) {
        // A tab picked in the More menu: the menu closes a moment after the pick.
        observer.observe(cover, { attributeFilter: ['aria-hidden', 'inert'] })
        return
      }
      request.end()
      frame.focus()
    }
    focusFrame()
    return () => observer.disconnect()
  }, [frameRef, ready, request, tabKey])
}
