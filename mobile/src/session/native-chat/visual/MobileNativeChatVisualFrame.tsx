import { memo, useEffect, useEffectEvent, useMemo, useRef } from 'react'
import { recomputeOn } from '../../../hooks/recompute-on'
import { StyleSheet, View } from 'react-native'
import {
  buildNativeChatVisualDocument,
  nativeChatVisualThemeMessage,
  newNativeChatVisualChannel,
  readNativeChatVisualFrameMessage
} from '../../../../../src/shared/native-chat/visuals/native-chat-visual-shell'
import { createNativeChatVisualHeightGovernor } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-height-governor'
import type { MobileNativeChatVisualHostMode } from './mobile-native-chat-visual-host-document'
import { mobileNativeChatVisualTheme } from './mobile-native-chat-visual-theme'
import {
  MOBILE_NATIVE_CHAT_VISUAL_FRAME_PATH,
  mobileNativeChatVisualDocumentMessage
} from './mobile-native-chat-visual-frame-contract'
import { useMobileNativeChatVisualFrameGrant } from './use-mobile-native-chat-visual-frame-grant'
import { useMobileColorScheme } from '../../../theme/use-mobile-color-scheme'

export type MobileNativeChatVisualFrameProps = {
  html: string
  hasLocalImages: boolean
  title: string
  mode: MobileNativeChatVisualHostMode
  onFailed: () => void
  /** The visual's own document height as it reports it, for a view that lays the visual out in
   *  full. Only a scripted frame can tell, through a shell that passes the reports up. */
  onContentHeight?: (height: number) => void
}

// Frames keep a fixed inline height and scroll inside; they are not fitted to the visual.
export const MOBILE_NATIVE_CHAT_VISUAL_INLINE_HEIGHT = 320
// A view that scales the whole visual cannot scroll inside it, so it takes far taller ones than a chat does.
const FULL_LAYOUT_MAX_HEIGHT = 20_000

export const MobileNativeChatVisualFrame = memo(function MobileNativeChatVisualFrame({
  html,
  hasLocalImages,
  title,
  mode,
  onContentHeight
}: MobileNativeChatVisualFrameProps) {
  const scripted = useMobileNativeChatVisualFrameGrant()
  const allowExternalOrigins = hasLocalImages === false
  return (
    <View style={mode === 'inline' ? styles.inline : styles.fullscreen}>
      {scripted ? (
        <ScriptedVisualFrame
          html={html}
          allowExternalOrigins={allowExternalOrigins}
          title={title}
          onContentHeight={onContentHeight}
        />
      ) : (
        <SealedVisualFrame html={html} allowExternalOrigins={allowExternalOrigins} title={title} />
      )}
    </View>
  )
})

// The shell's frame document has its own opaque origin and policy, so author scripts never run under the page's.
function ScriptedVisualFrame({
  html,
  allowExternalOrigins,
  title,
  onContentHeight
}: {
  html: string
  allowExternalOrigins: boolean
  title: string
  onContentHeight?: (height: number) => void
}) {
  const colorScheme = useMobileColorScheme()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const loadedRef = useRef(false)
  // One channel per visual; the document is built at handoff so it paints in the current theme.
  const channel = useMemo(
    () => recomputeOn([html, allowExternalOrigins], () => newNativeChatVisualChannel()),
    [html, allowExternalOrigins]
  )
  const reportHeight = useEffectEvent((height: number) => onContentHeight?.(height))
  const wantsHeight = onContentHeight !== undefined

  useEffect(() => {
    if (!wantsHeight) {
      return
    }
    // Desktop's guard on a visual's reports: clamped, rate-limited, runaway growth frozen.
    const governor = createNativeChatVisualHeightGovernor(FULL_LAYOUT_MAX_HEIGHT)
    let latest: number | null = null
    let deferred: ReturnType<typeof setTimeout> | null = null
    const apply = (): void => {
      deferred = null
      if (latest === null) {
        return
      }
      const decision = governor.decide(latest, performance.now())
      if (decision.kind === 'apply') {
        reportHeight(decision.height)
      } else if (decision.kind === 'defer') {
        deferred = setTimeout(apply, decision.retryInMs)
      }
    }
    const onMessage = (event: MessageEvent): void => {
      const frameWindow = frameRef.current?.contentWindow
      if (!frameWindow || event.source !== frameWindow) {
        return
      }
      const message = readNativeChatVisualFrameMessage(event.data, channel)
      if (message?.kind !== 'size') {
        return
      }
      latest = message.height
      if (!deferred) {
        apply()
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      if (deferred) {
        clearTimeout(deferred)
      }
    }
  }, [channel, wantsHeight])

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
          theme: mobileNativeChatVisualTheme(colorScheme),
          allowExternalOrigins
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
function SealedVisualFrame({
  html,
  allowExternalOrigins,
  title
}: {
  html: string
  allowExternalOrigins: boolean
  title: string
}) {
  const colorScheme = useMobileColorScheme()
  const document = useMemo(
    () =>
      buildNativeChatVisualDocument({
        html,
        channel: 'sealed',
        theme: mobileNativeChatVisualTheme(colorScheme),
        allowExternalOrigins
      }),
    // Sealed frames run no script, so a scheme rebuild loses no state.
    [html, colorScheme, allowExternalOrigins]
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
  inline: { width: '100%', height: MOBILE_NATIVE_CHAT_VISUAL_INLINE_HEIGHT },
  fullscreen: { flex: 1 }
})
