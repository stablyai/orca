import { useAppStore } from '@/store'
import {
  isToolCallBlock,
  type NativeChatBlock
} from '../../../../../shared/native-chat/native-chat-types'
import { useNativeChatVisualOwner } from '../media/visuals/native-chat-visual-owner'
import { NativeChatMcpAppViewCard } from './NativeChatMcpAppViewCard'

/**
 * The MCP App views of a tool run, one card per call whose tool has one. Drawn outside the run's
 * collapsed list, where a read's image is: a view is the call's result, not a detail of it.
 */
export function NativeChatMcpAppViews({
  blocks
}: {
  blocks: readonly NativeChatBlock[]
}): React.JSX.Element | null {
  const owner = useNativeChatVisualOwner()
  const enabled = useAppStore((state) => state.settings?.nativeChatMcpAppViews !== false)
  if (!owner || !enabled) {
    return null
  }
  const cards = blocks.flatMap((block) =>
    isToolCallBlock(block) && block.mcpApp && block.callId
      ? [
          <NativeChatMcpAppViewCard
            key={block.callId}
            owner={owner}
            callId={block.callId}
            app={block.mcpApp}
            ended={block.state !== 'running'}
          />
        ]
      : []
  )
  return cards.length > 0 ? <>{cards}</> : null
}
