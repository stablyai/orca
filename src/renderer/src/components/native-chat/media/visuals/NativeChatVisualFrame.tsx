import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { cn } from '@/lib/class-names'
import { openHttpLink } from '@/lib/browser/navigation/http-link-routing'
import {
  NATIVE_CHAT_VISUAL_FRAME_NAME_PREFIX,
  NATIVE_CHAT_VISUAL_PONG_TIMEOUT_MS,
  buildNativeChatVisualDocument,
  nativeChatVisualPingMessage,
  newNativeChatVisualChannel,
  nativeChatVisualThemeMessage,
  readNativeChatVisualFrameMessage,
  readNativeChatVisualPong
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-shell'
import type { NativeChatVisualDocument } from './native-chat-visual-read-client'
import { createNativeChatVisualHeightGovernor } from '../../../../../../shared/native-chat/visuals/native-chat-visual-height-governor'
import type { ReaderGesture } from '../../viewport/scroll/native-chat-autoscroll'
import { useNativeChatVisualTheme } from './use-native-chat-visual-theme'
import { useWebviewDragPassthroughActive } from '../../../browser-pane/host-guest/drag/use-webview-drag-passthrough-active'
import { useNativeChatVisualPanZoom } from './use-native-chat-visual-pan-zoom'
import { NATIVE_CHAT_CONTEXT_MENU_EXEMPT_PROPS } from '../../pane/actions/native-chat-context-menu-targets'

/** Height reserved before a visual reports its own, so the reply below does not jump far. */
export const NATIVE_CHAT_VISUAL_RESERVED_HEIGHT = 160
const KEPT_VISUAL_HEIGHTS = 64
const keptVisualHeights = new Map<string, number>()

function rememberVisualHeight(revision: string, height: number): void {
  keptVisualHeights.delete(revision)
  keptVisualHeights.set(revision, height)
  while (keptVisualHeights.size > KEPT_VISUAL_HEIGHTS) {
    const oldest = keptVisualHeights.keys().next().value
    if (oldest === undefined) {
      break
    }
    keptVisualHeights.delete(oldest)
  }
}
// Allow one link per Chromium activation window so one click cannot open multiple pages.
const LINK_COOLDOWN_MS = 5_000

/** Use an opaque script-only frame and restyle in place; unanswered later loads retire it as a tripwire, not a security boundary. */
export function NativeChatVisualFrame({
  document: visual,
  title,
  themeScope,
  onRetired,
  onReaderGesture,
  zoom = 1,
  onZoomChange
}: {
  document: NativeChatVisualDocument
  title: string
  /** Magnifies without reflow inside a fixed box; above 100% the page is dragged to pan. */
  zoom?: number
  onZoomChange?: (zoom: number) => void
  /** An element already mounted where the frame sits, so the first paint wears that scope's theme. */
  themeScope: RefObject<Element | null>
  onRetired: () => void
  /** Uncancelled input; the transcript owner checks whether the conversation moved. */
  onReaderGesture?: (gesture: ReaderGesture) => void
}): React.JSX.Element {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const theme = useNativeChatVisualTheme(themeScope)
  // Why: a frame takes the pointer stream from Orca's document, so a tab dragged over it could not drop here.
  const dragPassthrough = useWebviewDragPassthroughActive()
  // The latest theme for the next document build and the load-time post, without rebuilding on it.
  const themeRef = useRef(theme)
  const onReaderGestureRef = useRef(onReaderGesture)
  const revisionRef = useRef(visual.revision)
  useLayoutEffect(() => {
    themeRef.current = theme
    onReaderGestureRef.current = onReaderGesture
    revisionRef.current = visual.revision
  }, [onReaderGesture, theme, visual.revision])
  const [height, setHeight] = useState(
    () => keptVisualHeights.get(visual.revision) ?? NATIVE_CHAT_VISUAL_RESERVED_HEIGHT
  )
  const loadsRef = useRef(0)
  // The latest later load still awaiting an answer, and the timer that retires the frame.
  const unansweredRef = useRef<{ id: number; timer: ReturnType<typeof setTimeout> } | null>(null)

  // Fail closed: only visuals explicitly verified to have no host-resolved local images get CDN access.
  const allowExternalOrigins = visual.hasLocalImages === false
  const staticLinksRef = useRef(visual.staticLinks)
  const allowExternalOriginsRef = useRef(allowExternalOrigins)
  useLayoutEffect(() => {
    staticLinksRef.current = visual.staticLinks
    allowExternalOriginsRef.current = allowExternalOrigins
  }, [allowExternalOrigins, visual.staticLinks])

  // Built once per revision: the theme at build time paints first, later themes arrive by message.
  const built = useMemo(() => {
    const channel = newNativeChatVisualChannel()
    return {
      channel,
      srcDoc: buildNativeChatVisualDocument({
        html: visual.html,
        channel,
        theme: themeRef.current,
        allowExternalOrigins
      })
    }
  }, [allowExternalOrigins, visual.html])

  const {
    viewportRef,
    overlayRef,
    offset,
    dragging,
    zoomAtPagePoint,
    onPointerDown,
    onPointerMove,
    onPointerUp
  } = useNativeChatVisualPanZoom({ zoom, onZoomChange, height })

  // Attach before paint so an early postMessage from srcDoc cannot land before the listener exists.
  useLayoutEffect(() => {
    const frame = frameRef.current
    const remembered = keptVisualHeights.get(revisionRef.current)
    if (remembered !== undefined) {
      setHeight(remembered)
    }
    loadsRef.current = 0
    const governor = createNativeChatVisualHeightGovernor()
    let deferred: ReturnType<typeof setTimeout> | null = null
    let latestReported: number | null = null
    let lastLinkAt = -Infinity
    const applyHeight = (): void => {
      deferred = null
      if (latestReported === null) {
        return
      }
      const decision = governor.decide(latestReported, performance.now())
      if (decision.kind === 'apply') {
        rememberVisualHeight(revisionRef.current, decision.height)
        setHeight(decision.height)
      } else if (decision.kind === 'defer') {
        deferred = setTimeout(applyHeight, decision.retryInMs)
      }
    }
    const onMessage = (event: MessageEvent): void => {
      if (!frame || event.source !== frame.contentWindow) {
        return
      }
      const pong = readNativeChatVisualPong(event.data, built.channel)
      if (pong !== null) {
        if (pong === unansweredRef.current?.id) {
          clearTimeout(unansweredRef.current.timer)
          unansweredRef.current = null
        }
        return
      }
      const message = readNativeChatVisualFrameMessage(event.data, built.channel)
      if (!message) {
        return
      }
      if (message.kind === 'size') {
        latestReported = message.height
        if (!deferred) {
          applyHeight()
        }
        return
      }
      if (message.kind === 'zoom') {
        zoomAtPagePoint(message.deltaY, message.deltaMode, { x: message.x, y: message.y })
        return
      }
      if (message.kind === 'reader-scroll') {
        onReaderGestureRef.current?.(
          message.input === 'wheel'
            ? { kind: 'wheel', deltaY: message.deltaY, zoom: false }
            : message.input === 'press'
              ? { kind: 'content-press' }
              : { kind: 'touch-drag' }
        )
        return
      }
      // Require recent input in this focused frame; this blocks load-time opens but cannot prove the gesture named this link.
      // When isolated, restrict opens to static <a href> URLs from the pre-inlining HTML to prevent forged dynamic URLs
      // (static-anchor selection still requires a user gesture and opens a visible system browser tab).
      if (!allowExternalOriginsRef.current && !staticLinksRef.current?.has(message.url)) {
        return
      }
      const now = performance.now()
      if (
        window.document.activeElement !== frame ||
        navigator.userActivation?.isActive !== true ||
        now - lastLinkAt < LINK_COOLDOWN_MS
      ) {
        return
      }
      lastLinkAt = now
      openHttpLink(message.url, { forceSystemBrowser: true })
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      if (deferred) {
        clearTimeout(deferred)
      }
    }
  }, [built.channel, zoomAtPagePoint])

  // A frame rebuilt for a new revision, hidden, or unmounted owes no answer.
  useEffect(
    () => () => {
      if (unansweredRef.current) {
        clearTimeout(unansweredRef.current.timer)
        unansweredRef.current = null
      }
    },
    [built.channel]
  )

  useEffect(() => {
    if (loadsRef.current > 0) {
      frameRef.current?.contentWindow?.postMessage(
        nativeChatVisualThemeMessage(theme, built.channel),
        '*'
      )
    }
  }, [built.channel, theme])

  return (
    <div
      ref={viewportRef}
      className="relative w-full overflow-hidden transition-[height] duration-150 ease-out"
      style={{ height: height * Math.min(zoom, 1) }}
    >
      <iframe
        key={built.channel}
        ref={frameRef}
        name={`${NATIVE_CHAT_VISUAL_FRAME_NAME_PREFIX}${built.channel}`}
        title={title}
        srcDoc={built.srcDoc}
        // Never allow-same-origin: the opaque origin keeps the page away from Orca's own.
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="block w-full border-0 bg-transparent"
        style={{
          height,
          transform:
            zoom === 1 ? undefined : `translate(${offset.x}px, ${offset.y}px) scale(${zoom})`,
          transformOrigin: '0 0',
          transition: dragging ? undefined : 'transform 150ms ease-out',
          colorScheme: theme.colorScheme,
          pointerEvents: dragPassthrough ? 'none' : undefined
        }}
        onLoad={(event) => {
          loadsRef.current += 1
          const frameWindow = event.currentTarget.contentWindow
          if (loadsRef.current > 1) {
            // A tripwire for a frame gone blank or to another page (WebKit also loads on `#x`).
            if (unansweredRef.current) {
              clearTimeout(unansweredRef.current.timer)
            }
            unansweredRef.current = {
              id: loadsRef.current,
              timer: setTimeout(onRetired, NATIVE_CHAT_VISUAL_PONG_TIMEOUT_MS)
            }
            frameWindow?.postMessage(
              nativeChatVisualPingMessage(loadsRef.current, built.channel),
              '*'
            )
          }
          // Covers a theme change that landed while the page loaded.
          frameWindow?.postMessage(
            nativeChatVisualThemeMessage(themeRef.current, built.channel),
            '*'
          )
        }}
      />
      {zoom > 1 ? (
        // Above the page while zoomed: the frame would otherwise swallow the drag and the pinch.
        <div
          ref={overlayRef}
          {...NATIVE_CHAT_CONTEXT_MENU_EXEMPT_PROPS}
          className={cn(
            'absolute inset-0 touch-none',
            dragging ? 'cursor-grabbing' : 'cursor-grab'
          )}
          style={{ pointerEvents: dragPassthrough ? 'none' : undefined }}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
          onDoubleClick={() => onZoomChange?.(1)}
        />
      ) : null}
    </div>
  )
}
