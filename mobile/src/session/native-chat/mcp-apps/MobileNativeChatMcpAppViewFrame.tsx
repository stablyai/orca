import { useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import type { McpAppDisplayMode } from '../../../../../src/shared/mcp-apps/mcp-app-protocol'
import type { McpAppHostHandlers } from '../../../../../src/shared/mcp-apps/mcp-app-view-actions'
import type { AgentSessionMcpAppView } from '../../../../../src/shared/mcp-apps/mcp-app-view-record'
import { useMobileColors, useMobileColorScheme } from '../../../theme/use-mobile-color-scheme'
import { MOBILE_NATIVE_CHAT_VISUAL_FRAME_PATH } from '../visual/mobile-native-chat-visual-frame-contract'
import { mobileNativeChatVisualTheme } from '../visual/mobile-native-chat-visual-theme'
import {
  MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT,
  MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MIN_HEIGHT,
  startMobileNativeChatMcpAppViewExchange,
  type MobileNativeChatMcpAppViewExchange
} from './mobile-native-chat-mcp-app-view-exchange'

export type MobileNativeChatMcpAppViewFrameProps = {
  view: AgentSessionMcpAppView
  /** No result is still to come, so a call without one ended without it. */
  settled: boolean
  title: string
  displayMode: McpAppDisplayMode
  /** What the card answers; sizes are the frame's own. */
  handlers: McpAppHostHandlers
  /** The height an inline view asks for, already within the card's limits. */
  onInlineHeight?: (height: number) => void
  /** Brings an enlarged view back into its card. */
  onClose: () => void
  closeLabel: string
}

// Use DOM styles because this is an iframe, not a React Native view.
const IFRAME_STYLE = {
  display: 'block',
  border: 'none',
  width: '100%',
  flex: 1,
  minHeight: 0,
  backgroundColor: 'transparent'
} as const
const INLINE_BOX = {
  display: 'flex',
  flexDirection: 'column',
  width: '100%',
  height: '100%'
} as const
// Enlarged, the same frame is laid over the whole page: moving or remounting it would reload the view.
const FULLSCREEN_BOX = {
  display: 'flex',
  flexDirection: 'column',
  position: 'fixed',
  inset: 0,
  zIndex: 1000,
  paddingTop: 'env(safe-area-inset-top)',
  paddingBottom: 'env(safe-area-inset-bottom)'
} as const
const BAR = {
  display: 'flex',
  alignItems: 'center',
  gap: 8,
  padding: '8px 12px',
  fontSize: 15,
  fontWeight: 600
} as const
const CLOSE = {
  marginLeft: 'auto',
  border: 'none',
  background: 'transparent',
  fontSize: 22,
  lineHeight: '22px',
  padding: 4,
  cursor: 'pointer'
} as const

/** One view in the shell's frame document, and the host's side of its exchange. */
export function MobileNativeChatMcpAppViewFrame(
  props: MobileNativeChatMcpAppViewFrameProps
): React.JSX.Element {
  const { view, settled, displayMode } = props
  const colorScheme = useMobileColorScheme()
  const colors = useMobileColors()
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const exchangeRef = useRef<MobileNativeChatMcpAppViewExchange | null>(null)
  const latest = useRef({ props, colorScheme })
  useLayoutEffect(() => {
    latest.current = { props, colorScheme }
  }, [colorScheme, props])
  // Why by content: each read of the view brings a new object, and a new key rebuilds the frame.
  const declaredCsp = JSON.stringify(view.csp ?? null)
  const documentKey = useMemo(() => `${view.html.length}:${declaredCsp}`, [declaredCsp, view.html])

  useEffect(() => {
    const exchange = startMobileNativeChatMcpAppViewExchange({
      view: latest.current.props.view,
      title: latest.current.props.title,
      post: (message) => frameRef.current?.contentWindow?.postMessage(message, '*'),
      surface: () => ({
        theme: mobileNativeChatVisualTheme(latest.current.colorScheme),
        displayMode: latest.current.props.displayMode,
        container:
          latest.current.props.displayMode === 'fullscreen'
            ? { width: window.innerWidth, height: frameRef.current?.clientHeight }
            : {}
      }),
      hostVersion: '0.0.0',
      // A press inside the view activates this page too (the frame keeps the focus it took).
      pressed: () =>
        navigator.userActivation?.isActive === true &&
        frameRef.current !== null &&
        document.activeElement === frameRef.current,
      handlers: {
        // The card's handlers keep one identity for a call, so the ones in hand now stay right.
        ...latest.current.props.handlers,
        sizeChanged: ({ height }) => {
          if (height !== undefined) {
            latest.current.props.onInlineHeight?.(
              Math.min(
                MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT,
                Math.max(MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MIN_HEIGHT, Math.round(height))
              )
            )
          }
        }
      }
    })
    exchangeRef.current = exchange
    const onMessage = (event: MessageEvent): void => {
      if (frameRef.current && event.source === frameRef.current.contentWindow) {
        exchange.receive(event.data)
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      exchange.dispose()
      exchangeRef.current = null
    }
  }, [documentKey])

  // The view is told its input once, and how the call ended once that is known.
  useEffect(() => {
    const bridge = exchangeRef.current?.bridge
    if (!bridge) {
      return
    }
    bridge.setToolInput(view.input)
    if (view.result) {
      bridge.setToolResult(view.result)
    } else if (view.cancelled || view.resultTooLarge || settled) {
      bridge.setToolCancelled(
        view.resultTooLarge
          ? 'The result is too large to show.'
          : 'The call ended without a result.'
      )
    }
  }, [documentKey, settled, view.cancelled, view.input, view.result, view.resultTooLarge])

  useEffect(() => {
    exchangeRef.current?.bridge.hostContextChanged()
  }, [documentKey, colorScheme, displayMode])

  const fullscreen = displayMode === 'fullscreen'
  return (
    <div
      style={
        fullscreen
          ? { ...FULLSCREEN_BOX, backgroundColor: colors.bgBase, color: colors.textPrimary }
          : INLINE_BOX
      }
    >
      {fullscreen ? (
        <div style={{ ...BAR, borderBottom: `1px solid ${colors.borderSubtle}` }}>
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {props.title}
          </span>
          <button
            type="button"
            aria-label={props.closeLabel}
            onClick={props.onClose}
            style={{ ...CLOSE, color: colors.textSecondary }}
          >
            ×
          </button>
        </div>
      ) : null}
      <iframe
        key={documentKey}
        ref={frameRef}
        title={props.title}
        src={MOBILE_NATIVE_CHAT_VISUAL_FRAME_PATH}
        // Never allow-same-origin: the opaque origin keeps the view away from the page's.
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        style={IFRAME_STYLE}
        onLoad={() => exchangeRef.current?.frameLoaded()}
      />
    </div>
  )
}
