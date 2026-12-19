import { useMemo, type ReactNode } from 'react'
import {
  isTextBlock,
  type NativeChatBlock
} from '../../../../../src/shared/native-chat/native-chat-types'
import { MobileModSite } from './MobileModSite'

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
          typeof text === 'string' && text !== words
            ? [{ type: 'text', text }, ...blocks.filter((block) => !isTextBlock(block))]
            : blocks
        )
      }}
    </MobileModSite>
  )
}
