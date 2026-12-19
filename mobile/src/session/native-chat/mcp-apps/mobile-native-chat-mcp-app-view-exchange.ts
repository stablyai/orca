import { attachMcpAppDocumentLink } from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-document-link'
import { buildMcpAppDocument } from '../../../../../src/shared/native-chat/mcp-apps/native-chat-mcp-app-document'
import {
  createMcpAppHost,
  type McpAppHost,
  type McpAppHostOptions
} from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-host'
import type { McpAppSnapshot } from '../../../../../src/shared/native-chat/mcp-apps/native-chat-mcp-app'
import type { McpAppDisplayMode } from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-host-extras'
import { mcpAppStyleVariables } from '../../../../../src/shared/native-chat/mcp-apps/mcp-app-style-variables'
import type { NativeChatVisualTheme } from '../../../../../src/shared/native-chat/visuals/native-chat-visual-theme'
import { mobileNativeChatVisualDocumentMessage } from '../visual/mobile-native-chat-visual-frame-contract'

export const MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MIN_HEIGHT = 80
export const MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT = 480

export type McpAppHostHandlers = Pick<McpAppHostOptions, 'callTool' | 'readResource'> & {
  openLink: (url: string) => Promise<boolean>
  message: (text: string) => boolean
  requestDisplayMode: (mode: McpAppDisplayMode) => McpAppDisplayMode
  sizeChanged?: (size: { height: number }) => void
}

export function mobileNativeChatMcpAppViewNeedsNetwork(view: McpAppSnapshot): boolean {
  return !!(
    view.csp?.connectDomains?.length ||
    view.csp?.resourceDomains?.length ||
    view.csp?.baseUriDomains?.length
  )
}

export type MobileNativeChatMcpAppViewExchange = {
  bridge: McpAppHost
  frameLoaded: () => void
  dispose: () => void
}

/** The shell passes the nested guest's MessagePort to the page. Replies stay on that port. */
export function startMobileNativeChatMcpAppViewExchange(options: {
  view: McpAppSnapshot
  title: string
  frame: HTMLIFrameElement
  onClose: () => void
  surface: () => {
    theme: NativeChatVisualTheme
    displayMode: McpAppDisplayMode
    container: { width?: number; height?: number }
  }
  handlers: McpAppHostHandlers
  hostVersion: string
  onPress: (at: number) => void
  pressed: () => boolean
}): MobileNativeChatMcpAppViewExchange {
  const { view, frame, handlers } = options
  const proof = Array.from(crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0')
  ).join('')
  let opening: number | undefined
  async function open(url: string, signal?: AbortSignal): Promise<void> {
    signal?.throwIfAborted()
    const id = link.openingGesture()
    if (id === undefined || id === opening || !options.pressed()) {
      throw new Error('Tap a link to open it.')
    }
    opening = id
    try {
      if (!(await handlers.openLink(url))) {
        throw new Error('The link could not be opened.')
      }
    } catch (error) {
      if (opening === id) {
        opening = undefined
      }
      throw error
    }
  }
  const link = attachMcpAppDocumentLink(
    frame,
    proof,
    (data, trackOpen) => {
      if (
        typeof data === 'object' &&
        data &&
        'reader' in data &&
        'proof' in data &&
        data.proof === proof
      ) {
        if (
          data.reader === 'press' &&
          'at' in data &&
          typeof data.at === 'number' &&
          Number.isFinite(data.at)
        ) {
          options.onPress(data.at)
          return
        }
        if (data.reader === 'escape' && options.surface().displayMode === 'fullscreen') {
          options.onClose()
          return
        }
        if (
          typeof data.reader === 'string' &&
          /^https?:\/\//i.test(data.reader) &&
          options.pressed()
        ) {
          void open(data.reader).catch(() => {})
        }
        return
      }
      bridge.receive(data, trackOpen)
    },
    () => {
      bridge.dispose()
      options.onClose()
    }
  )
  const bridge = createMcpAppHost({
    appVersion: options.hostVersion,
    toolsDisabled: view.toolsDisabled,
    resourcesOnly: view.verifiedResources,
    csp: undefined,
    post: link.post,
    hostContext: () => {
      const { theme, displayMode, container } = options.surface()
      const width = container.width ?? frame.clientWidth
      return {
        theme: theme.colorScheme,
        styles: { variables: mcpAppStyleVariables(theme.tokens) },
        displayMode,
        availableDisplayModes: ['inline', 'fullscreen'],
        platform: 'mobile',
        containerDimensions:
          displayMode === 'fullscreen'
            ? { width, height: container.height ?? frame.clientHeight }
            : { width, maxHeight: MOBILE_NATIVE_CHAT_MCP_APP_VIEW_MAX_HEIGHT },
        locale: navigator.language,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
        userAgent: 'orca/mobile',
        deviceCapabilities: { touch: true, hover: false },
        ...(view.tool ? { toolInfo: { tool: view.tool } } : {})
      }
    },
    onSizeChanged: (height) => handlers.sizeChanged?.({ height }),
    onRequestTeardown: options.onClose,
    callTool: handlers.callTool,
    readResource: handlers.readResource,
    openLink: open,
    extras: {
      sendMessage: async (text, signal) => {
        signal.throwIfAborted()
        if (!options.pressed() || !handlers.message(text)) {
          throw new Error('Tap to insert a draft.')
        }
        options.onClose()
        return 'draft' as const
      },
      requestDisplayMode: async (mode) =>
        mode === 'inline' || (mode === 'fullscreen' && options.pressed())
          ? handlers.requestDisplayMode(mode)
          : options.surface().displayMode
    }
  })
  return {
    bridge,
    frameLoaded: () => {
      const html = buildMcpAppDocument({
        html: view.html,
        csp: undefined,
        colorScheme: options.surface().theme.colorScheme,
        proof
      })
      frame.contentWindow?.postMessage(
        mobileNativeChatVisualDocumentMessage(html, options.title),
        '*'
      )
    },
    dispose: () => {
      bridge.dispose()
      link.dispose()
    }
  }
}
