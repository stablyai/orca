import { useContext } from 'react'
import {
  isToolCallBlock,
  type NativeChatBlock
} from '../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatMcpAppViewSourceContext } from './mobile-native-chat-mcp-app-view-source'
import { MobileNativeChatMcpAppViewCard } from './MobileNativeChatMcpAppViewCard'
import { useMobileNativeChatMcpAppViewsSetting } from './use-mobile-native-chat-mcp-app-views-setting'
import type { MobileNativeChatMcpAppViewSource } from './mobile-native-chat-mcp-app-view-source'

/**
 * The MCP App views of a tool run, one card per call whose tool has one. Drawn outside the run's
 * collapsed list, where a read's image is: a view is the call's result, not a detail of it.
 */
export function MobileNativeChatMcpAppViews({
  blocks
}: {
  blocks: readonly NativeChatBlock[]
}): React.JSX.Element | null {
  const source = useContext(MobileNativeChatMcpAppViewSourceContext)
  const calls = blocks.filter(
    (block) => isToolCallBlock(block) && block.mcpApp !== undefined && block.callId !== undefined
  )
  return source && calls.length > 0 ? <ViewsOfRun source={source} blocks={calls} /> : null
}

// Mounted only for a run that has a view, so a chat without views never asks for the setting.
function ViewsOfRun({
  source,
  blocks
}: {
  source: MobileNativeChatMcpAppViewSource
  blocks: readonly NativeChatBlock[]
}): React.JSX.Element | null {
  const enabled = useMobileNativeChatMcpAppViewsSetting(source.client)
  if (enabled !== true) {
    return null
  }
  return (
    <>
      {blocks.flatMap((block) =>
        isToolCallBlock(block) && block.mcpApp && block.callId
          ? [
              <MobileNativeChatMcpAppViewCard
                key={block.callId}
                source={source}
                callId={block.callId}
                app={block.mcpApp}
                ended={block.state !== 'running'}
              />
            ]
          : []
      )}
    </>
  )
}
