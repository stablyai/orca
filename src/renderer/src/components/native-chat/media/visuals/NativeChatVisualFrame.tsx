import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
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

/** Height reserved before a visual reports its own, so the reply below does not jump far. */
export const NATIVE_CHAT_VISUAL_RESERVED_HEIGHT = 160
/** Matches the `size-6` action bar plus `mb-1` gap rendered above a live visual frame. */
export const NATIVE_CHAT_VISUAL_HEADER_HEIGHT = 28
const KEPT_VISUAL_HEIGHTS = 64 * 2 // A visual can have both a revision and a file key.
const keptVisualHeights = new Map<string, number>()

export function peekRememberedVisualHeight(key: string): number | undefined {
  return keptVisualHeights.get(key)
}

function rememberVisualHeight(key: string, height: number): void {
  keptVisualHeights.delete(key)
  keptVisualHeights.set(key, height)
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
  heightMemoryKey,
  fill = false,
  onRetired,
  onReaderGesture,
  onEscape
}: {
  document: NativeChatVisualDocument
  title: string
  /** An element already mounted where the frame sits, so the first paint wears that scope's theme. */
  themeScope: RefObject<Element | null>
  /** Stable visual identity so hidden placeholders reuse the last measured height across mounts. */
  heightMemoryKey?: string
  /** Fill the parent instead of fitting the document; the page scrolls itself. */
  fill?: boolean
  onRetired: () => void
  /** Uncancelled input; the transcript owner checks whether the conversation moved. */
  onReaderGesture?: (gesture: ReaderGesture) => void
  /** A trusted Escape from inside the page, after the visual had its chance to handle it. */
  onEscape?: () => void
}): React.JSX.Element {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const theme = useNativeChatVisualTheme(themeScope)
  // Why: a frame takes the pointer stream from Orca's document, so a tab dragged over it could not drop here.
  const dragPassthrough = useWebviewDragPassthroughActive()
  // The latest theme for the next document build and the load-time post, without rebuilding on it.
  const themeRef = useRef(theme)
  const onReaderGestureRef = useRef(onReaderGesture)
  const onEscapeRef = useRef(onEscape)
  const revisionRef = useRef(visual.revision)
  const heightMemoryKeyRef = useRef(heightMemoryKey)
  useLayoutEffect(() => {
    themeRef.current = theme
    onReaderGestureRef.current = onReaderGesture
    onEscapeRef.current = onEscape
    revisionRef.current = visual.revision
    heightMemoryKeyRef.current = heightMemoryKey
  }, [heightMemoryKey, onEscape, onReaderGesture, theme, visual.revision])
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

  const [reported, setReported] = useState<{ channel: string; height: number }>()
  // The same HTML can have a different height in another pane.
  const measuredHeight = reported?.channel === built.channel ? reported.height : undefined
  const height =
    measuredHeight ??
    (heightMemoryKey ? keptVisualHeights.get(heightMemoryKey) : undefined) ??
    keptVisualHeights.get(visual.revision) ??
    reported?.height ??
    NATIVE_CHAT_VISUAL_RESERVED_HEIGHT

  // Attach before paint so an early postMessage from srcDoc cannot land before the listener exists.
  useLayoutEffect(() => {
    const frame = frameRef.current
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
        if (heightMemoryKeyRef.current && heightMemoryKeyRef.current !== revisionRef.current) {
          rememberVisualHeight(heightMemoryKeyRef.current, decision.height)
        }
        setReported({ channel: built.channel, height: decision.height })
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
        if (!fill) {
          latestReported = message.height
          if (!deferred) {
            applyHeight()
          }
        }
        return
      }
      if (message.kind === 'escape') {
        onEscapeRef.current?.()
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
  }, [built.channel, fill])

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
      className={fill ? 'size-full min-h-0' : 'w-full'}
      style={fill ? undefined : { height }}
      data-native-chat-visual-loading={!fill && measuredHeight === undefined ? '' : undefined}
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
        className="block size-full border-0 bg-transparent"
        style={{
          height:
            !fill && measuredHeight === undefined ? NATIVE_CHAT_VISUAL_RESERVED_HEIGHT : undefined,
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
    </div>
  )
}
