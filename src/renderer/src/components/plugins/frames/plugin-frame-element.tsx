import React from 'react'
import { ORCA_BROWSER_GUEST_WEB_PREFERENCES_ATTRIBUTE } from '../../../../../shared/browser/guest-lifecycle/browser-guest-web-preferences'
import type { PluginFrameGuest } from '../../../../../shared/plugins/frames/plugin-frame-bridge'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import { useWebviewDragPassthroughActive } from '../../browser-pane/host-guest/drag/use-webview-drag-passthrough-active'
import './plugin-frame-host'
import { pluginWebviewFrameWindow, type PluginFrameWindow } from './plugin-frame-host-lanes'

/** A mounted plugin frame: a srcdoc `<iframe>` (browser clients) or an isolated `<webview>` guest. */
export type PluginFrameElement = HTMLElement

type GuestElement = HTMLElement & { send: (channel: string, ...args: unknown[]) => void }

function isGuestElement(element: HTMLElement): element is GuestElement {
  return element.tagName === 'WEBVIEW' && 'send' in element && typeof element.send === 'function'
}

export function pluginFrameWindowOf(element: PluginFrameElement | null): PluginFrameWindow | null {
  if (!element) {
    return null
  }
  if (element instanceof HTMLIFrameElement) {
    return element.contentWindow
  }
  return isGuestElement(element) ? pluginWebviewFrameWindow(element) : null
}

/** The guest preload sends `(envelope, userActivation)`; anything else on the element is ignored. */
export function readPluginGuestMessage(
  event: Event,
  channel: string
): { data: unknown; gesture: number } | null {
  if (!('channel' in event) || event.channel !== channel || !('args' in event)) {
    return null
  }
  const args = event.args
  if (!Array.isArray(args) || args.length === 0) {
    return null
  }
  // The preload's isolated-world stamp: `{ gesture }`, the serial of the input that activated it.
  const stamp: unknown = args[1]
  const gesture =
    typeof stamp === 'object' && stamp !== null && 'gesture' in stamp ? stamp.gesture : 0
  return {
    data: args[0],
    gesture:
      typeof gesture === 'number' && Number.isSafeInteger(gesture) && gesture > 0 ? gesture : 0
  }
}

/** Guests need Electron's `<webview>`; browser clients never receive a guest from main. */
export function usablePluginFrameGuest(
  guest: PluginFrameGuest | undefined
): PluginFrameGuest | null {
  return guest && !isWebClientLocation() ? guest : null
}

const focusRefused = new WeakSet<HTMLElement>()

/** Belt to `inert`: while `refusing()`, focus landing in `element` is handed straight back. */
export function refuseFocusWhile(element: HTMLElement, refusing: () => boolean): () => void {
  const onFocus = (event: FocusEvent): void => {
    if (refusing() && event.target instanceof HTMLElement) {
      event.target.blur()
    }
  }
  element.addEventListener('focusin', onFocus)
  return () => element.removeEventListener('focusin', onFocus)
}

/** Belt to `inert`: if anything focuses the hidden guest anyway, hand focus straight back. */
function refuseFocus(element: HTMLElement | null): void {
  if (!element || focusRefused.has(element)) {
    return
  }
  focusRefused.add(element)
  refuseFocusWhile(element, () => true)
}

/**
 * Hands focus back to Orca before a frame under `container` is hidden, as a browser guest does
 * before it is detached: a focused guest that disappears can let macOS bring another app forward.
 */
export function moveFocusOutOfPluginFrames(container: HTMLElement): void {
  const active = document.activeElement
  if (active instanceof HTMLElement && container.contains(active)) {
    active.blur()
    window.focus()
  }
}

type PluginFrameViewProps = {
  frameRef: React.RefObject<PluginFrameElement | null>
  guest: PluginFrameGuest | null
  srcDoc: string
  name: string
  title: string
  onLoad: () => void
  /** A declarative panel's module runner: present for IPC, never seen or focused. */
  hidden?: boolean
}

export function PluginFrameView({
  frameRef,
  guest,
  srcDoc,
  name,
  title,
  onLoad,
  hidden = false
}: PluginFrameViewProps): React.JSX.Element {
  // Why: a frame takes the pointer stream from Orca's document, so a tab dragged over it could not drop here.
  // Native drags are left alone so plugins still receive file drops from Orca's explorer.
  const dragPassthrough = useWebviewDragPassthroughActive(!hidden, { ignoreNativeDrags: true })
  const dragStyle: React.CSSProperties | undefined = dragPassthrough
    ? { pointerEvents: 'none' }
    : undefined
  const setFrame = (element: PluginFrameElement | null): void => {
    frameRef.current = element
  }
  if (guest && hidden) {
    return (
      // Inert: the runner must never take focus (keys would vanish into it), and its own
      // activation never counts; only presses on Orca's controls do.
      <div inert aria-hidden="true" className="pointer-events-none absolute size-0 overflow-hidden">
        <webview
          ref={(element: PluginFrameElement | null) => {
            setFrame(element)
            refuseFocus(element)
          }}
          partition={guest.partition}
          // Why unthrottled: a zero-size guest still has to answer events and pings promptly.
          webpreferences={`${ORCA_BROWSER_GUEST_WEB_PREFERENCES_ATTRIBUTE},backgroundThrottling=false`}
          src={guest.url}
          title={title}
          tabIndex={-1}
          className="size-0"
        />
      </div>
    )
  }
  if (guest) {
    return (
      // Main admits only this plugin's partition with this origin, and pins the guest's preload
      // and web preferences itself; these attributes are requests, not authority.
      <webview
        ref={setFrame}
        partition={guest.partition}
        webpreferences={ORCA_BROWSER_GUEST_WEB_PREFERENCES_ATTRIBUTE}
        src={guest.url}
        title={title}
        className="flex min-h-0 w-full flex-1 border-0 bg-background"
        style={dragStyle}
      />
    )
  }
  return (
    <iframe
      ref={setFrame}
      // SECURITY: never add allow-same-origin — the srcdoc frame must stay an
      // opaque origin so plugin UI cannot reach the app DOM, storage, or IPC.
      // The srcdoc itself is the host CSP shell wrapped around plugin HTML.
      sandbox="allow-scripts"
      name={name}
      srcDoc={srcDoc}
      onLoad={onLoad}
      title={title}
      className="min-h-0 w-full flex-1 border-0 bg-background"
      style={dragStyle}
    />
  )
}
