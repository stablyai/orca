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
} from '#shared/native-chat/visuals/native-chat-visual-shell'
import {
  isNativeChatVisualOpenImageEnvelope,
  readNativeChatVisualOpenImageMessage
} from '#shared/native-chat/visuals/native-chat-visual-open-image'
import type { NativeChatVisualDocument } from './native-chat-visual-read-client'
import { createNativeChatVisualHeightGovernor } from '#shared/native-chat/visuals/native-chat-visual-height-governor'
import type { ReaderGesture } from '../../viewport/scroll/native-chat-autoscroll'
import {
  copyableNativeChatImageSrc,
  keepPreviewOpenForChatMenu
} from '../images/native-chat-image-copy'
import { NativeChatMediaViewer } from '../notes/NativeChatMediaViewer'
import { nominateNativeChatMediaViewerOpener } from '../notes/use-native-chat-media-viewer-focus'
import { useNativeChatVisualTheme } from './use-native-chat-visual-theme'
import { useWebviewDragPassthroughActive } from '../../../browser-pane/host-guest/drag/use-webview-drag-passthrough-active'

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
// Throttle repeated image-open envelopes before running payload validation.
const IMAGE_OPEN_COOLDOWN_MS = 250

type ZoomedVisualImage = { src: string; alt: string; key: number }

function isActiveVisualFrameGesture(frame: HTMLIFrameElement): boolean {
  return window.document.activeElement === frame && navigator.userActivation?.isActive === true
}

function readGatedVisualOpenImage(
  data: unknown,
  channel: string,
  frame: HTMLIFrameElement,
  lastImageAt: { current: number }
): { handled: false } | { handled: true; image: { src: string; alt: string } | null } {
  if (!isNativeChatVisualOpenImageEnvelope(data, channel)) {
    return { handled: false }
  }
  const now = performance.now()
  if (!isActiveVisualFrameGesture(frame) || now - lastImageAt.current < IMAGE_OPEN_COOLDOWN_MS) {
    return { handled: true, image: null }
  }
  lastImageAt.current = now
  return { handled: true, image: readNativeChatVisualOpenImageMessage(data, channel) }
}

function focusHostContainerAfterClose(
  frame: HTMLIFrameElement | null,
  container: HTMLDivElement | null
): void {
  if (window.document.activeElement === frame) {
    frame?.blur()
    container?.focus({ preventScroll: true })
  }
}

const SVG_DATA_URI = /^data:image\/svg\+xml(?:[;,]|$)/i

function VisualImageZoomDialog({
  image,
  fallbackTitle,
  opener,
  onClose
}: {
  image: ZoomedVisualImage | null
  fallbackTitle: string
  opener: RefObject<Element | null>
  onClose: () => void
}): React.JSX.Element {
  const isSvg = Boolean(image && SVG_DATA_URI.test(image.src))
  return (
    <NativeChatMediaViewer
      open={image !== null}
      onOpenChange={(open) => {
        if (!open) {
          onClose()
        }
      }}
      src={image?.src ?? null}
      imageKey={image ? String(image.key) : undefined}
      title={image?.alt || fallbackTitle}
      source={image && !isSvg ? { url: image.src } : {}}
      opener={opener}
      annotatable={Boolean(image)}
      downloadHidden={isSvg}
      copySrc={copyableNativeChatImageSrc(image?.src)}
      onInteractOutside={keepPreviewOpenForChatMenu}
    />
  )
}

/** Use an opaque script-only frame and restyle in place; unanswered later loads retire it as a tripwire, not a security boundary. */
export function NativeChatVisualFrame({
  document: visual,
  title,
  themeScope,
  onRetired,
  onReaderGesture
}: {
  document: NativeChatVisualDocument
  title: string
  /** An element already mounted where the frame sits, so the first paint wears that scope's theme. */
  themeScope: RefObject<Element | null>
  onRetired: () => void
  /** Uncancelled input; the transcript owner checks whether the conversation moved. */
  onReaderGesture?: (gesture: ReaderGesture) => void
}): React.JSX.Element {
  const containerRef = useRef<HTMLDivElement | null>(null)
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
  const [zoomedImage, setZoomedImage] = useState<ZoomedVisualImage | null>(null)
  const imageOpenIdRef = useRef(0)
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
    const lastImageAt = { current: -Infinity }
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
      // Gate image opens on focus, user activation, and cooldown before touching or validating `src`.
      const imageOpen = readGatedVisualOpenImage(event.data, built.channel, frame, lastImageAt)
      if (imageOpen.handled) {
        if (imageOpen.image) {
          // Restore focus to the host wrapper on dismissal so dismissal's userActivation never re-arms the iframe.
          nominateNativeChatMediaViewerOpener(containerRef.current)
          imageOpenIdRef.current += 1
          setZoomedImage({ ...imageOpen.image, key: imageOpenIdRef.current })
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
      if (message.kind !== 'open-link') {
        return
      }
      // Require recent input in this focused frame; this blocks load-time opens but cannot prove the gesture named this link.
      // When isolated, restrict opens to static <a href> URLs from the pre-inlining HTML to prevent forged dynamic URLs
      // (static-anchor selection still requires a user gesture and opens a visible system browser tab).
      if (!allowExternalOriginsRef.current && !staticLinksRef.current?.has(message.url)) {
        return
      }
      const now = performance.now()
      if (!isActiveVisualFrameGesture(frame) || now - lastLinkAt < LINK_COOLDOWN_MS) {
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
  }, [built.channel])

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
    <>
      <div ref={containerRef} tabIndex={-1} className="w-full outline-none" style={{ height }}>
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
      <VisualImageZoomDialog
        image={zoomedImage}
        fallbackTitle={title}
        opener={containerRef}
        onClose={() => {
          setZoomedImage(null)
          focusHostContainerAfterClose(frameRef.current, containerRef.current)
        }}
      />
    </>
  )
}
