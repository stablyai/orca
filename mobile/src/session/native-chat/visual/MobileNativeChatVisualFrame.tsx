import { memo, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { recomputeOn } from '../../../hooks/recompute-on'
import { StyleSheet, View } from 'react-native'
import {
  buildNativeChatVisualDocument,
  nativeChatVisualThemeMessage,
  newNativeChatVisualChannel,
  readNativeChatVisualFrameMessage
} from '../../../../../src/shared/native-chat/visuals/native-chat-visual-shell'
import {
  NATIVE_CHAT_VISUAL_PROMPT_REFUSALS,
  nativeChatVisualPromptReply
} from '../../../../../src/shared/native-chat/visuals/native-chat-visual-prompt'
import { createNativeChatVisualHeightGovernor } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-height-governor'
import { openExternalLink } from '../../../platform/external-links/external-link'
import { MobileNativeChatFollowUpSendContext } from '../transcript/follow-up/mobile-native-chat-follow-up-send'
import {
  MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT,
  type MobileNativeChatVisualHostMode
} from './mobile-native-chat-visual-host-document'
import { mobileNativeChatVisualTheme } from './mobile-native-chat-visual-theme'
import {
  MOBILE_NATIVE_CHAT_VISUAL_FRAME_PATH,
  mobileNativeChatVisualDocumentMessage
} from './mobile-native-chat-visual-frame-contract'
import { useMobileNativeChatVisualFrameGrant } from './use-mobile-native-chat-visual-frame-grant'
import { useMobileColorScheme } from '../../../theme/use-mobile-color-scheme'

export type MobileNativeChatVisualFrameProps = {
  html: string
  title: string
  mode: MobileNativeChatVisualHostMode
  onFailed: () => void
}

// A sealed frame runs no script, so it can't report its height: it keeps this one and scrolls inside.
const SEALED_INLINE_HEIGHT = 320
// One link or prompt per activation window, so one tap cannot act twice.
const ACTION_COOLDOWN_MS = 5_000

export const MobileNativeChatVisualFrame = memo(function MobileNativeChatVisualFrame({
  html,
  title,
  mode
}: MobileNativeChatVisualFrameProps) {
  const scripted = useMobileNativeChatVisualFrameGrant()
  const [fitted, setFitted] = useState(MOBILE_NATIVE_CHAT_VISUAL_INITIAL_HEIGHT)
  const inlineHeight = scripted ? fitted : SEALED_INLINE_HEIGHT
  return (
    <View style={mode === 'inline' ? { width: '100%', height: inlineHeight } : styles.fullscreen}>
      {scripted ? (
        <ScriptedVisualFrame
          html={html}
          title={title}
          onHeight={mode === 'inline' ? setFitted : undefined}
        />
      ) : (
        <SealedVisualFrame html={html} title={title} />
      )}
    </View>
  )
})

// The shell's frame document has its own opaque origin and policy, so author scripts never run under the page's.
function ScriptedVisualFrame({
  html,
  title,
  onHeight
}: {
  html: string
  title: string
  /** Inline frames fit the visual's reported height; fullscreen ones fill the screen. */
  onHeight?: (height: number) => void
}) {
  const colorScheme = useMobileColorScheme()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const loadedRef = useRef(false)
  // One channel per visual; the document is built at handoff so it paints in the current theme.
  const channel = useMemo(() => recomputeOn([html], () => newNativeChatVisualChannel()), [html])
  const followUp = useContext(MobileNativeChatFollowUpSendContext)
  const latest = useRef({ followUp, onHeight })
  useEffect(() => {
    latest.current = { followUp, onHeight }
  }, [followUp, onHeight])

  // The visual posts past the shell's relay to this page; only its own window, on its channel, is heard.
  useEffect(() => {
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
        latest.current.onHeight?.(decision.height)
      } else if (decision.kind === 'defer') {
        deferred = setTimeout(applyHeight, decision.retryInMs)
      }
    }
    const onMessage = (event: MessageEvent): void => {
      const frame = frameRef.current
      const relay = frame?.contentWindow
      // An opaque window throws on an index it lacks, so a relay that hasn't nested its visual yet is skipped.
      if (
        !frame ||
        !relay ||
        event.source === null ||
        relay.length === 0 ||
        event.source !== relay[0]
      ) {
        return
      }
      const message = readNativeChatVisualFrameMessage(event.data, channel)
      if (!message || message.kind === 'reader-scroll') {
        return
      }
      if (message.kind === 'size') {
        // A full-screen frame fills the screen whatever its content measures.
        if (!latest.current.onHeight) {
          return
        }
        latestReported = message.height
        if (!deferred) {
          applyHeight()
        }
        return
      }
      // A tap in the visual focuses its relay and activates this page too; the cooldown keeps it to one action.
      const now = performance.now()
      const gestured =
        document.activeElement === frame && navigator.userActivation?.isActive === true
      const rested = now - lastActionAt >= ACTION_COOLDOWN_MS
      if (message.kind === 'open-link') {
        if (gestured && rested) {
          lastActionAt = now
          void openExternalLink(message.url)
        }
        return
      }
      // The relay hands the page's later messages to the visual.
      const reply = (error?: string): void =>
        relay.postMessage(nativeChatVisualPromptReply(message.id, channel, error), '*')
      const send = latest.current.followUp?.send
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
  }, [channel])

  useEffect(() => {
    if (loadedRef.current) {
      frameRef.current?.contentWindow?.postMessage(
        nativeChatVisualThemeMessage(mobileNativeChatVisualTheme(colorScheme), channel),
        '*'
      )
    }
  }, [channel, colorScheme])

  return (
    <iframe
      key={channel}
      ref={frameRef}
      title={title}
      src={MOBILE_NATIVE_CHAT_VISUAL_FRAME_PATH}
      // Never allow-same-origin: the opaque origin keeps the visual away from the page's.
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      style={IFRAME_STYLE}
      onLoad={() => {
        loadedRef.current = true
        const document = buildNativeChatVisualDocument({
          html,
          channel,
          theme: mobileNativeChatVisualTheme(colorScheme)
        })
        frameRef.current?.contentWindow?.postMessage(
          mobileNativeChatVisualDocumentMessage(document, title),
          '*'
        )
      }}
    />
  )
}

// srcdoc inherits the shell CSP, so older shells keep visuals static and sandboxed with an opaque origin.
function SealedVisualFrame({ html, title }: { html: string; title: string }) {
  const colorScheme = useMobileColorScheme()
  const document = useMemo(
    () =>
      buildNativeChatVisualDocument({
        html,
        channel: 'sealed',
        theme: mobileNativeChatVisualTheme(colorScheme)
      }),
    // Sealed frames run no script, so a scheme rebuild loses no state.
    [html, colorScheme]
  )
  return (
    <iframe
      title={title}
      sandbox=""
      srcDoc={document}
      referrerPolicy="no-referrer"
      style={IFRAME_STYLE}
    />
  )
}

// Use DOM styles because this is an iframe, not a React Native view.
const IFRAME_STYLE = {
  border: 'none',
  width: '100%',
  height: '100%',
  backgroundColor: 'transparent'
} as const

const styles = StyleSheet.create({
  fullscreen: { flex: 1 }
})
