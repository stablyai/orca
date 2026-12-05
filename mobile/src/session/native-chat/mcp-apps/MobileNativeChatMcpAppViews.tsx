import { useContext } from 'react'
import {
  isToolCallBlock,
  type NativeChatBlock
} from '../../../../../src/shared/native-chat/native-chat-types'
import { MobileNativeChatMcpAppViewSourceContext } from './mobile-native-chat-mcp-app-view-source'
import { MobileNativeChatMcpAppViewCard } from './MobileNativeChatMcpAppViewCard'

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
  if (!source) {
    return null
  }
  const cards = blocks.flatMap((block) =>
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
  )
  return cards.length > 0 ? <>{cards}</> : null
}
