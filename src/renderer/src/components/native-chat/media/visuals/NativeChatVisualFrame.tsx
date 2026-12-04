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
import {
  NATIVE_CHAT_VISUAL_PROMPT_REFUSALS,
  nativeChatVisualPromptReply
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-prompt'
import type { NativeChatVisualDocument } from './native-chat-visual-read-client'
import { createNativeChatVisualHeightGovernor } from '../../../../../../shared/native-chat/visuals/native-chat-visual-height-governor'
import type { ReaderGesture } from '../../viewport/scroll/native-chat-autoscroll'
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
// One link or prompt per Chromium activation window, so one click cannot act twice.
const ACTION_COOLDOWN_MS = 5_000

/** Use an opaque script-only frame and restyle in place; unanswered later loads retire it as a tripwire, not a security boundary. */
export function NativeChatVisualFrame({
  document: visual,
  title,
  themeScope,
  onRetired,
  onReaderGesture,
  onPrompt
}: {
  document: NativeChatVisualDocument
  title: string
  /** An element already mounted where the frame sits, so the first paint wears that scope's theme. */
  themeScope: RefObject<Element | null>
  onRetired: () => void
  /** Uncancelled input; the transcript owner checks whether the conversation moved. */
  onReaderGesture?: (gesture: ReaderGesture) => void
  /** Sends a visual's `sendPrompt` text as the user's message; absent where this chat can't take one. */
  onPrompt?: (text: string) => Promise<boolean>
}): React.JSX.Element {
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const theme = useNativeChatVisualTheme(themeScope)
  // Why: a frame takes the pointer stream from Orca's document, so a tab dragged over it could not drop here.
  const dragPassthrough = useWebviewDragPassthroughActive()
  // The latest theme for the next document build and the load-time post, without rebuilding on it.
  const themeRef = useRef(theme)
  const onReaderGestureRef = useRef(onReaderGesture)
  const onPromptRef = useRef(onPrompt)
  const revisionRef = useRef(visual.revision)
  useLayoutEffect(() => {
    themeRef.current = theme
    onReaderGestureRef.current = onReaderGesture
    onPromptRef.current = onPrompt
    revisionRef.current = visual.revision
  }, [onPrompt, onReaderGesture, theme, visual.revision])
  const [height, setHeight] = useState(
    () => keptVisualHeights.get(visual.revision) ?? NATIVE_CHAT_VISUAL_RESERVED_HEIGHT
  )
  const loadsRef = useRef(0)
  // The latest later load still awaiting an answer, and the timer that retires the frame.
  const unansweredRef = useRef<{ id: number; timer: ReturnType<typeof setTimeout> } | null>(null)

  // Built once per revision: the theme at build time paints first, later themes arrive by message.
  const built = useMemo(() => {
    const channel = newNativeChatVisualChannel()
    return {
      channel,
      srcDoc: buildNativeChatVisualDocument({
        html: visual.html,
        channel,
        theme: themeRef.current
      })
    }
  }, [visual.html])

  useEffect(() => {
    const frame = frameRef.current
    loadsRef.current = 0
    const governor = createNativeChatVisualHeightGovernor()
    let deferred: ReturnType<typeof setTimeout> | null = null
    let latestReported: number | null = null
    let lastActionAt = -Infinity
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
      if (message.kind === 'reader-scroll') {
        onReaderGestureRef.current?.(
          message.input === 'wheel'
            ? { kind: 'wheel', deltaY: message.deltaY, zoom: false }
            : { kind: 'touch-drag' }
        )
        return
      }
      // Require recent input in this focused frame; this blocks load-time actions but cannot prove the gesture named this one.
      const now = performance.now()
      const gestured =
        window.document.activeElement === frame && navigator.userActivation?.isActive === true
      const rested = now - lastActionAt >= ACTION_COOLDOWN_MS
      if (message.kind === 'open-link') {
        if (gestured && rested) {
          lastActionAt = now
          openHttpLink(message.url, { forceSystemBrowser: true })
        }
        return
      }
      const reply = (error?: string): void =>
        frame.contentWindow?.postMessage(
          nativeChatVisualPromptReply(message.id, built.channel, error),
          '*'
        )
      const send = onPromptRef.current
      if (!send) {
        return reply(NATIVE_CHAT_VISUAL_PROMPT_REFUSALS.unavailable)
      }
      if (message.text === null) {
        return reply(NATIVE_CHAT_VISUAL_PROMPT_REFUSALS.invalid)
      }
      if (!gestured) {
        return reply(NATIVE_CHAT_VISUAL_PROMPT_REFUSALS.noGesture)
      }
      if (!rested) {
        return reply(NATIVE_CHAT_VISUAL_PROMPT_REFUSALS.tooSoon)
      }
      lastActionAt = now
      void send(message.text).then((sent) =>
        reply(sent ? undefined : NATIVE_CHAT_VISUAL_PROMPT_REFUSALS.refused)
      )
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
    <div className="w-full" style={{ height }}>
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
  )
}
