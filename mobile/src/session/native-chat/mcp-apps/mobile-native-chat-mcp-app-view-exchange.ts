// The page's side of one view on a phone. The view runs two frames down: the shell's frame document
// nests it and relays messages both ways, so the page talks to the shell's frame only.

import {
  createMcpAppHostBridge,
  type McpAppHostBridge
} from '../../../../../src/shared/mcp-apps/mcp-app-host-bridge'
import {
  mcpAppHostCapabilitiesOf,
  mcpAppHostContextOf,
  type McpAppHostTheme
} from '../../../../../src/shared/mcp-apps/mcp-app-host-context'
import type { McpAppDisplayMode } from '../../../../../src/shared/mcp-apps/mcp-app-protocol'
import type { McpAppHostHandlers } from '../../../../../src/shared/mcp-apps/mcp-app-view-actions'
import {
  admitMcpAppViewCsp,
  buildMcpAppViewCsp,
  mcpAppViewNeedsNetwork
} from '../../../../../src/shared/mcp-apps/mcp-app-view-csp'
import {
  buildMcpAppViewDocument,
  newMcpAppViewChannel,
  readMcpAppViewShellMessage
} from '../../../../../src/shared/mcp-apps/mcp-app-view-document'
import type { AgentSessionMcpAppView } from '../../../../../src/shared/mcp-apps/mcp-app-view-record'
import { mobileNativeChatVisualDocumentMessage } from '../visual/mobile-native-chat-visual-frame-contract'

export const MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MIN_HEIGHT = 80
export const MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT = 480
/** A phone offers no floating view: there is no room beside the transcript. */
export const MOBILE_NATIVE_CHAT_MCP_APP_VIEW_DISPLAY_MODES: readonly McpAppDisplayMode[] = [
  'inline',
  'fullscreen'
]

/**
 * The shell's frame gives a view no network (its policy is fixed), so a view that declares origins
 * to reach cannot work on a phone and is not drawn.
 */
export function mobileNativeChatMcpAppViewNeedsNetwork(view: AgentSessionMcpAppView): boolean {
  return mcpAppViewNeedsNetwork(admitMcpAppViewCsp(view.csp))
}

export type MobileNativeChatMcpAppViewSurface = {
  theme: McpAppHostTheme
  displayMode: McpAppDisplayMode
  /** The box a full-screen view fills. */
  container: { width?: number; height?: number }
}

export type MobileNativeChatMcpAppViewExchange = {
  bridge: McpAppHostBridge
  /** The shell's frame document loaded: hand it the view to nest. */
  frameLoaded: () => void
  /** A message the shell's frame relayed up from the view. */
  receive: (data: unknown) => void
  dispose: () => void
}

export function startMobileNativeChatMcpAppViewExchange(options: {
  view: AgentSessionMcpAppView
  title: string
  /** Posts to the shell's frame, which relays to the view once it holds one. */
  post: (message: unknown) => void
  surface: () => MobileNativeChatMcpAppViewSurface
  handlers: McpAppHostHandlers
  hostVersion: string
  /** Whether the person is pressing inside the view now: a view's script alone opens no link. */
  pressed: () => boolean
}): MobileNativeChatMcpAppViewExchange {
  const { view, post } = options
  const channel = newMcpAppViewChannel()
  const admitted = admitMcpAppViewCsp(view.csp)
  // Both ways a view asks for a link (`ui/open-link` and a pressed anchor) need a real press.
  const openLink = (url: string): boolean | Promise<boolean> =>
    options.pressed() ? (options.handlers.openLink?.(url) ?? false) : false
  const bridge = createMcpAppHostBridge({
    send: post,
    hostInfo: { name: 'orca', version: options.hostVersion },
    // Context for the model is not offered here: a phone's send path does not attach it.
    hostCapabilities: () => mcpAppHostCapabilitiesOf({ csp: admitted, modelContext: false }),
    hostContext: () => {
      const surface = options.surface()
      return mcpAppHostContextOf({
        theme: surface.theme,
        displayMode: surface.displayMode,
        availableDisplayModes: [...MOBILE_NATIVE_CHAT_MCP_APP_VIEW_DISPLAY_MODES],
        container: surface.container,
        maxInlineHeight: MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT,
        platform: 'mobile',
        ...(view.toolDefinition ? { toolDefinition: view.toolDefinition } : {}),
        touch: true,
        hover: false
      })
    },
    handlers: { ...options.handlers, openLink }
  })
  return {
    bridge,
    frameLoaded: () =>
      post(
        mobileNativeChatVisualDocumentMessage(
          buildMcpAppViewDocument({ html: view.html, csp: buildMcpAppViewCsp(admitted), channel }),
          options.title
        )
      ),
    receive: (data) => {
      const shell = readMcpAppViewShellMessage(data, channel)
      if (shell?.kind === 'open-link') {
        void openLink(shell.url)
        return
      }
      if (shell) {
        // The transcript scrolls under the reader's finger without the view's help.
        return
      }
      bridge.receive(data)
    },
    dispose: () => bridge.dispose()
  }
}
