import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import { createStructuredAgentSessionMessageProjection } from '#shared/agent-session/view/structured-agent-session-message-stream'
import { nativeChatBotCardOf } from '#shared/native-chat/bot-cards/native-chat-bot-card-kind'
import type {
  NativeChatBlock,
  NativeChatMessage,
  NativeChatTextBlock
} from '#shared/native-chat/native-chat-types'
import { createStructuredQuestionProjection } from '#shared/native-chat/transcript/messages/structured-agent-question-projection'
import { projectStructuredOrcaCardItem } from '#shared/structured-automation-saved-projection'

/** Cards made of controls, with no host sentence to show in their place; a wait's row has none. */
function isControlOnlyItem({ body }: AgentJournalRenderItem): boolean {
  return (
    body.kind === 'tool-added' ||
    body.kind === 'bot-item-note' ||
    (body.kind === 'automation-saved' && !body.automation.once)
  )
}

function hasControls(block: NativeChatTextBlock): boolean {
  return Boolean(
    nativeChatBotCardOf(block) ||
    block.automationResult ||
    block.botContext ||
    block.tidyUp ||
    block.lookAroundOff ||
    block.tidyUpOff
  )
}

function readOnlyBlock(block: NativeChatBlock): NativeChatBlock {
  return block.type === 'text' && hasControls(block)
    ? { type: 'text', text: block.text, presentation: block.presentation, tone: block.tone }
    : block
}

/** Rows as the chat draws them, except that Orca's action cards read as the host's plain sentence. */
function projectReadOnlyItem(item: AgentJournalRenderItem): NativeChatMessage | null {
  const message = isControlOnlyItem(item) ? null : projectStructuredOrcaCardItem(item)
  return message?.role === 'system' &&
    message.blocks.some((block) => readOnlyBlock(block) !== block)
    ? { ...message, blocks: message.blocks.map(readOnlyBlock) }
    : message
}

const readOnlyTranscript = createStructuredQuestionProjection(projectReadOnlyItem)

/** One mounted preview's messages across journal commits. */
export function createReadOnlyChatProjection(): ReturnType<
  typeof createStructuredAgentSessionMessageProjection
> {
  return createStructuredAgentSessionMessageProjection(readOnlyTranscript.messages)
}
