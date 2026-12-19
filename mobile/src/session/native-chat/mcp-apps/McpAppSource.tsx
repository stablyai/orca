import type { MobileNativeChatOverlayProps } from '../MobileNativeChatOverlay'
import {
  MobileNativeChatMcpAppViewSourceContext,
  useMobileNativeChatMcpAppViewSource
} from './mobile-native-chat-mcp-app-view-source'

export function McpAppSource({
  controller,
  children
}: {
  controller: MobileNativeChatOverlayProps['controller']
  children: React.ReactNode
}): React.JSX.Element {
  const source = useMobileNativeChatMcpAppViewSource(
    controller.nativeChatVisualSource,
    controller.chatDraftKey
  )
  return (
    <MobileNativeChatMcpAppViewSourceContext.Provider value={source}>
      {children}
    </MobileNativeChatMcpAppViewSourceContext.Provider>
  )
}
