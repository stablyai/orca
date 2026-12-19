import { useMemo, type ReactNode } from 'react'
import {
  isTextBlock,
  type NativeChatBlock
} from '../../../../../src/shared/native-chat/native-chat-types'
import { MobileModSite } from './MobileModSite'

/** The mod's words where the reply's first were, so an attachment stays before or after them. */
function withWords(blocks: NativeChatBlock[], text: string): NativeChatBlock[] {
  const first = blocks.findIndex(isTextBlock)
  return blocks.flatMap((block, index): NativeChatBlock[] =>
    index === first ? [{ type: 'text', text }] : isTextBlock(block) ? [] : [block]
  )
}

/** An agent's settled reply (`AssistantMessage`). `children` draws its blocks, whose words a mod may
 *  have rewritten. */
export function MobileModMessageSite({
  messageId,
  blocks,
  settled,
  children
}: {
  messageId: string
  blocks: NativeChatBlock[]
  /** An agent's own reply with no more words to come. */
  settled: boolean
  children: (blocks: NativeChatBlock[]) => ReactNode
}): React.JSX.Element {
  const words = blocks
    .filter(isTextBlock)
    .map((block) => block.text)
    .join('\n\n')
  const offered = settled && words.trim() !== ''
  const props = useMemo(
    () => (offered ? { text: words, isFirstOfReply: true } : null),
    [offered, words]
  )
  return (
    <MobileModSite component="AssistantMessage" instanceId={messageId} props={props}>
      {(shown) => {
        const text = shown?.text
        return children(
          typeof text === 'string' && text !== words ? withWords(blocks, text) : blocks
        )
      }}
    </MobileModSite>
  )
}
