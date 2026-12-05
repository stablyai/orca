import { useEffect, useLayoutEffect, useMemo, useRef, type RefObject } from 'react'
import { openOwnedHttpLink } from '@/lib/browser/navigation/http-link-routing'
import { isWebClientLocation } from '@/app-shell/platform/web-client-location'
import {
  createMcpAppHostBridge,
  type McpAppHostBridge
} from '../../../../../shared/mcp-apps/mcp-app-host-bridge'
import {
  mcpAppHostContextOf,
  type McpAppHostContext
} from '../../../../../shared/mcp-apps/mcp-app-host-context'
import type { McpAppDisplayMode } from '../../../../../shared/mcp-apps/mcp-app-protocol'
import { MCP_APP_VIEW_LINK_COOLDOWN_MS } from '../../../../../shared/mcp-apps/mcp-app-view-actions'
import {
  admitMcpAppViewCsp,
  buildMcpAppViewCsp
} from '../../../../../shared/mcp-apps/mcp-app-view-csp'
import {
  MCP_APP_VIEW_FRAME_NAME_PREFIX,
  MCP_APP_VIEW_SANDBOX,
  buildMcpAppViewDocument,
  newMcpAppViewChannel,
  readMcpAppViewShellMessage
} from '../../../../../shared/mcp-apps/mcp-app-view-document'
import type { AgentSessionMcpAppView } from '../../../../../shared/mcp-apps/mcp-app-view-record'
import { createNativeChatVisualHeightGovernor } from '../../../../../shared/native-chat/visuals/native-chat-visual-height-governor'
import { useWebviewDragPassthroughActive } from '../../browser-pane/host-guest/drag/use-webview-drag-passthrough-active'
import { useNativeChatVisualTheme } from '../media/visuals/use-native-chat-visual-theme'
import type { ReaderGesture } from '../viewport/scroll/native-chat-autoscroll'
import {
  NATIVE_CHAT_MCP_APP_VIEW_DISPLAY_MODES,
  NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT,
  NATIVE_CHAT_MCP_APP_VIEW_MIN_HEIGHT,
  nativeChatMcpAppHostInfo,
  writeNativeChatMcpAppViewLog,
  type NativeChatMcpAppViewCardHandlers
} from './native-chat-mcp-app-view-host'

export type NativeChatMcpAppViewFrameProps = {
  view: AgentSessionMcpAppView
  /** No result is still to come, so a call without one ended without it. */
  settled: boolean
  title: string
  /** An element already mounted where the frame sits, so the first paint wears that scope's theme. */
  themeScope: RefObject<Element | null>
  displayMode: McpAppDisplayMode
  /** The box a lifted view fills. */
  container: { width?: number; height?: number }
  /** What the card answers; links, sizes and logs are the frame's own. */
  handlers: NativeChatMcpAppViewCardHandlers
  /** The height an inline view asks for, already within the card's limits. */
  onInlineHeight: (height: number) => void
  /** The view finished its handshake and declared these display modes (null: none declared). */
  onReady: (modes: readonly McpAppDisplayMode[] | null) => void
  /** Uncancelled input; the transcript owner checks whether the conversation moved. */
  onReaderGesture?: (gesture: ReaderGesture) => void
}

/** One view in a frame without an origin, and the host's side of its exchange. */
export function NativeChatMcpAppViewFrame(
  props: NativeChatMcpAppViewFrameProps
): React.JSX.Element {
  const { view, settled, displayMode, container } = props
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const bridgeRef = useRef<McpAppHostBridge | null>(null)
  const theme = useNativeChatVisualTheme(props.themeScope)
  // Why: a frame takes the pointer stream from Orca's document, so a tab dragged over it could not drop here.
  const dragPassthrough = useWebviewDragPassthroughActive()
  // Why by content: each read of the view brings a new object, and a new policy rebuilds the frame.
  const declaredCsp = JSON.stringify(view.csp ?? null)
  const admitted = useMemo(() => admitMcpAppViewCsp(JSON.parse(declaredCsp)), [declaredCsp])
  const latest = useRef({ props, theme, admitted })
  useLayoutEffect(() => {
    latest.current = { props, theme, admitted }
  }, [admitted, props, theme])

  // Built once per document: the theme and the data arrive by message, never by a rebuild.
  const built = useMemo(() => {
    const channel = newMcpAppViewChannel()
    return {
      channel,
      srcDoc: buildMcpAppViewDocument({
        html: view.html,
        csp: buildMcpAppViewCsp(admitted),
        channel
      })
    }
  }, [admitted, view.html])

  useEffect(() => {
    const frame = frameRef.current
    const governor = createNativeChatVisualHeightGovernor()
    let deferred: ReturnType<typeof setTimeout> | null = null
    let reported: number | null = null
    let lastLinkAt = -Infinity
    let ready = false
    const applyHeight = (): void => {
      deferred = null
      if (reported === null) {
        return
      }
      const decision = governor.decide(reported, performance.now())
      if (decision.kind === 'apply') {
        latest.current.props.onInlineHeight(
          Math.min(
            NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT,
            Math.max(NATIVE_CHAT_MCP_APP_VIEW_MIN_HEIGHT, decision.height)
          )
        )
      } else if (decision.kind === 'defer') {
        deferred = setTimeout(applyHeight, decision.retryInMs)
      }
    }
    // A link opens only on a real press inside this frame, and one at a time.
    const openLink = (url: string): boolean => {
      const now = performance.now()
      if (
        window.document.activeElement !== frame ||
        navigator.userActivation?.isActive !== true ||
        now - lastLinkAt < MCP_APP_VIEW_LINK_COOLDOWN_MS
      ) {
        return false
      }
      lastLinkAt = now
      // A public page in the person's own browser, whichever host runs the chat.
      openOwnedHttpLink(url, { sourceOwner: { kind: 'local' }, forceSystemBrowser: true })
      return true
    }
    const hostContext = (): McpAppHostContext => {
      const now = latest.current
      return mcpAppHostContextOf({
        theme: now.theme,
        displayMode: now.props.displayMode,
        availableDisplayModes: [...NATIVE_CHAT_MCP_APP_VIEW_DISPLAY_MODES],
        container: now.props.container,
        maxInlineHeight: NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT,
        platform: isWebClientLocation() ? 'web' : 'desktop',
        ...(now.props.view.toolDefinition ? { toolDefinition: now.props.view.toolDefinition } : {}),
        locale: navigator.language,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        touch: navigator.maxTouchPoints > 0,
        hover: window.matchMedia('(hover: hover)').matches
      })
    }
    const bridge = createMcpAppHostBridge({
      send: (message) => frame?.contentWindow?.postMessage(message, '*'),
      hostInfo: nativeChatMcpAppHostInfo(),
      hostCapabilities: () => ({
        openLinks: {},
        logging: {},
        // Offered even while the agent rests: a call then answers that it is not running.
        serverTools: {},
        serverResources: {},
        sandbox: { csp: latest.current.admitted, permissions: {} }
      }),
      hostContext,
      handlers: {
        callTool: (name, args) => latest.current.props.handlers.callTool(name, args),
        readResource: (uri) => latest.current.props.handlers.readResource(uri),
        message: (text) => latest.current.props.handlers.message(text),
        updateModelContext: (context) => latest.current.props.handlers.updateModelContext(context),
        requestDisplayMode: (mode) => latest.current.props.handlers.requestDisplayMode(mode),
        openLink,
        sizeChanged: ({ height }) => {
          if (height !== undefined) {
            reported = height
            if (!deferred) {
              applyHeight()
            }
          }
        },
        log: (level, data) => writeNativeChatMcpAppViewLog(latest.current.props.view, level, data)
      }
    })
    bridgeRef.current = bridge
    const onMessage = (event: MessageEvent): void => {
      if (!frame || event.source !== frame.contentWindow) {
        return
      }
      const shell = readMcpAppViewShellMessage(event.data, built.channel)
      if (shell?.kind === 'open-link') {
        openLink(shell.url)
        return
      }
      if (shell?.kind === 'reader-scroll') {
        latest.current.props.onReaderGesture?.(
          shell.input === 'wheel'
            ? { kind: 'wheel', deltaY: shell.deltaY, zoom: false }
            : { kind: 'touch-drag' }
        )
        return
      }
      bridge.receive(event.data)
      // A view that loads again starts its handshake over, and is ready again after it.
      if (bridge.isReady() !== ready) {
        ready = bridge.isReady()
        if (ready) {
          latest.current.props.onReady(bridge.viewDisplayModes())
        }
      }
    }
    window.addEventListener('message', onMessage)
    return () => {
      window.removeEventListener('message', onMessage)
      if (deferred) {
        clearTimeout(deferred)
      }
      // Why not awaited: the frame leaves the document in this same commit, so no answer can arrive.
      void bridge.teardown('The view was closed.', 0)
      bridge.dispose()
      bridgeRef.current = null
    }
  }, [built.channel])

  // The view is told its input once, and how the call ended once that is known.
  useEffect(() => {
    const bridge = bridgeRef.current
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
  }, [built.channel, settled, view.cancelled, view.input, view.result, view.resultTooLarge])

  useEffect(() => {
    bridgeRef.current?.hostContextChanged()
  }, [built.channel, container.height, container.width, displayMode, theme])

  return (
    <iframe
      key={built.channel}
      ref={frameRef}
      name={`${MCP_APP_VIEW_FRAME_NAME_PREFIX}${built.channel}`}
      title={props.title}
      srcDoc={built.srcDoc}
      sandbox={MCP_APP_VIEW_SANDBOX}
      referrerPolicy="no-referrer"
      data-native-chat-mcp-app-view-frame
      className="block size-full border-0 bg-transparent"
      style={{
        colorScheme: theme.colorScheme,
        pointerEvents: dragPassthrough ? 'none' : undefined
      }}
    />
  )
}
