// One plugin panel on the phone. Its page runs in the shell's chat visual frame (scripts on, no
// network, opaque origin), nested in the srcdoc child that frame makes. The desktop builds the page
// with the nested transport: it posts to this window, which answers through the frame's relay.
import { useEffect, useRef } from 'react'
import { StyleSheet, View } from 'react-native'
import {
  FRAME_EVENTS,
  type PluginFrameTheme
} from '../../../src/shared/plugins/frames/plugin-frame-bridge'
import {
  PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER,
  PANEL_SHELL_TOKENS_PLACEHOLDER
} from '../../../src/shared/plugins/frames/plugin-panel-shell-placeholders'
import { PANEL_DESIGN_TOKEN_ALLOWLIST } from '../../../src/shared/plugins/frames/plugin-panel-design-tokens'
import {
  PLUGIN_PROTOCOL_VERSION,
  pluginError,
  pluginEvent,
  pluginFailure,
  pluginOutcomeResponse,
  pluginRequestId,
  readPluginEnvelope,
  type PluginEnvelope,
  type PluginHostCallOutcome
} from '../../../src/shared/plugins/frames/plugin-protocol'
import { getMobileUiLocale } from '../i18n/mobile-i18n'
import {
  MOBILE_NATIVE_CHAT_VISUAL_FRAME_PATH,
  mobileNativeChatVisualDocumentMessage
} from '../session/native-chat/visual/mobile-native-chat-visual-frame-contract'
import { mobileNativeChatVisualTheme } from '../session/native-chat/visual/mobile-native-chat-visual-theme'
import type { MobileColorScheme } from '../theme/mobile-theme'
import { useMobileColorScheme } from '../theme/use-mobile-color-scheme'

/** The desktop's panel tokens, from the palette chat visuals already map to desktop names. */
export function phonePanelTheme(colorScheme: MobileColorScheme): PluginFrameTheme {
  const tokens: Record<string, string> = mobileNativeChatVisualTheme(colorScheme).tokens
  return {
    colorScheme,
    tokens: PANEL_DESIGN_TOKEN_ALLOWLIST.filter((name) => tokens[name])
      .map((name) => `--orca-${name.slice(2)}:${tokens[name].replaceAll(/[{}<>;]/g, '')}`)
      .join(';')
  }
}

export function MobilePluginPanelFrame({
  html,
  title,
  callHost
}: {
  /** The srcdoc shell `plugins.readPanelEntry` returned, theme placeholders still in it. */
  html: string
  title: string
  callHost: (action: string, params: unknown) => Promise<PluginHostCallOutcome>
}) {
  const colorScheme = useMobileColorScheme()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const loadedRef = useRef(false)
  const schemeRef = useRef(colorScheme)
  schemeRef.current = colorScheme
  const callHostRef = useRef(callHost)
  callHostRef.current = callHost

  useEffect(() => {
    // Ids the panel cancelled while the desktop was still answering; their answers are dropped.
    const inFlight = new Set<number>()
    const post = (message: PluginEnvelope) =>
      frameRef.current?.contentWindow?.postMessage(message, '*')
    const onMessage = (event: MessageEvent) => {
      // Only the relay's child is the panel; its null origin leaves the Window as the identity.
      if (!event.source || event.source !== frameRef.current?.contentWindow?.[0]) {
        return
      }
      const message = readPluginEnvelope(event.data)
      if (!message) {
        const id = pluginRequestId(event.data)
        if (id !== null) {
          post(pluginFailure(id, pluginError('invalid_request', 'malformed request envelope')))
        }
        return
      }
      if (message.kind === 'evt' && message.event === FRAME_EVENTS.ready) {
        // No `api` or `methods`: the desktop built the shell with the iframe's own, which `hello` would only repeat.
        post(
          pluginEvent(FRAME_EVENTS.hello, {
            protocol: PLUGIN_PROTOCOL_VERSION,
            surface: 'panel',
            theme: phonePanelTheme(schemeRef.current),
            locale: getMobileUiLocale()
          })
        )
      } else if (message.kind === 'cancel') {
        inFlight.delete(message.id)
      } else if (message.kind === 'req') {
        const { id } = message
        inFlight.add(id)
        void callHostRef
          .current(message.method, message.params)
          .then(
            (outcome) => pluginOutcomeResponse(id, outcome),
            (error: unknown) =>
              pluginFailure(
                id,
                pluginError('action_failed', error instanceof Error ? error.message : String(error))
              )
          )
          .then((response) => {
            if (inFlight.delete(id)) {
              post(response)
            }
          })
      }
    }
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [html])

  useEffect(() => {
    if (loadedRef.current) {
      frameRef.current?.contentWindow?.postMessage(
        pluginEvent(FRAME_EVENTS.theme, phonePanelTheme(colorScheme)),
        '*'
      )
    }
  }, [colorScheme])

  return (
    <View style={styles.fill}>
      <iframe
        key={html}
        ref={frameRef}
        title={title}
        src={MOBILE_NATIVE_CHAT_VISUAL_FRAME_PATH}
        // Never allow-same-origin: the opaque origin keeps the panel away from the page and its bridge.
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={IFRAME_STYLE}
        onLoad={() => {
          loadedRef.current = true
          const theme = phonePanelTheme(schemeRef.current)
          const page = html
            .replace(PANEL_SHELL_COLOR_SCHEME_PLACEHOLDER, () => theme.colorScheme)
            .replace(PANEL_SHELL_TOKENS_PLACEHOLDER, () => theme.tokens)
          frameRef.current?.contentWindow?.postMessage(
            mobileNativeChatVisualDocumentMessage(page, title),
            '*'
          )
        }}
      />
    </View>
  )
}

const styles = StyleSheet.create({ fill: { flex: 1 } })

// Use DOM styles because this is an iframe, not a React Native view.
const IFRAME_STYLE = { border: 0, width: '100%', height: '100%', display: 'block' } as const
