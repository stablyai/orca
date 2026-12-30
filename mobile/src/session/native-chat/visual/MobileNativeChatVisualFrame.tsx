import { memo, useEffect, useMemo, useRef } from 'react'
import { recomputeOn } from '../../../hooks/recompute-on'
import { StyleSheet, View } from 'react-native'
import {
  buildNativeChatVisualDocument,
  nativeChatVisualThemeMessage,
  newNativeChatVisualChannel
} from '../../../../../src/shared/native-chat/visuals/native-chat-visual-shell'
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
}

// Frames keep a fixed inline height and scroll inside; they are not fitted to the visual.
const INLINE_HEIGHT = 320

// WebKit applies touch-action per document and resets it in each scroller, so the chat's own rule misses a pinch here.
const INLINE_WITHOUT_PAGE_ZOOM = '<style>html{min-height:100%}*{touch-action:pan-x pan-y}</style>'

export const MobileNativeChatVisualFrame = memo(function MobileNativeChatVisualFrame({
  html: visualHtml,
  hasLocalImages,
  title,
  mode
}: MobileNativeChatVisualFrameProps) {
  const scripted = useMobileNativeChatVisualFrameGrant()
  const allowExternalOrigins = hasLocalImages === false
  const html = mode === 'inline' ? INLINE_WITHOUT_PAGE_ZOOM + visualHtml : visualHtml
  return (
    <View style={mode === 'inline' ? styles.inline : styles.fullscreen}>
      {scripted ? (
        <ScriptedVisualFrame
          html={html}
          allowExternalOrigins={allowExternalOrigins}
          title={title}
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
  title
}: {
  html: string
  allowExternalOrigins: boolean
  title: string
}) {
  const colorScheme = useMobileColorScheme()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const loadedRef = useRef(false)
  // One channel per visual; the document is built at handoff so it paints in the current theme.
  const channel = useMemo(
    () => recomputeOn([html, allowExternalOrigins], () => newNativeChatVisualChannel()),
    [html, allowExternalOrigins]
  )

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
  inline: { width: '100%', height: INLINE_HEIGHT },
  fullscreen: { flex: 1 }
})
