import type {
  AgentJournalItemBody,
  AgentJournalRenderItem
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { isStructuredAgentSessionCommandEntry } from '../../../../shared/agent-session/requests/structured-agent-session-command-entry'
import { withoutCodexAutomationCardBlocks } from '../../../../shared/agent-session/view/messages/codex-automation-cards'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { withoutNativeChatNarration } from '../../../../shared/native-chat/transcript/row-content/native-chat-narration'
import { withoutNativeChatVisualDirectiveLines } from '../../../../shared/native-chat/visuals/native-chat-visual-directive'

/** Row-local facts status selection seeks by index instead of decoding bodies; never cross-row verdicts. */
export function journalItemStatusMetadata(item: AgentJournalRenderItem) {
  const { body } = item
  return [
    body.kind === 'message' ? body.role : null,
    Number(isStructuredAgentSessionCommandEntry(body)),
    journalItemLifecycleState(body),
    Number(hasAssistantProse(item)),
    item.turnScope?.kind ?? null
  ]
}

export function journalItemLifecycleState(body: AgentJournalItemBody): string | null {
  const turn = readAgentJournalTurn(body)
  if (turn) {
    return turn.state
  }
  if (body.kind === 'approval' || body.kind === 'question') {
    return body.resolution.state
  }
  return body.kind === 'tool-call' ? body.state : null
}

/** Same prose test as the assistant preview, so selection never skips a row the preview would show. */
function hasAssistantProse(item: AgentJournalRenderItem): boolean {
  const body = withoutCodexAutomationCardBlocks(item)?.body
  if (body?.kind !== 'message' || body.role !== 'assistant') {
    return false
  }
  const prose = withoutNativeChatNarration(body.blocks).flatMap((block) =>
    block.type === 'text' ? [block.text] : []
  )
  return withoutNativeChatVisualDirectiveLines(prose.join('\n')).trim() !== ''
}
