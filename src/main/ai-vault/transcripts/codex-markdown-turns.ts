import type { ConversationMarkdownTurn } from '../../../shared/native-chat/transcript/conversation-markdown'
import { readCodexLocalHistory } from '../../native-chat/transcript-history/codex/codex-local-history'
import { isCodexVisibleHistoryRecord } from '../../native-chat/transcript-decoding/transcript-line-decoders-codex'
import { asRecord } from '../parsing/session-record-fields'
import { isHiddenContextOpening } from '../parsing/session-scanner-text-normalization'
import { codexUserRequestContent } from '../scanners/codex/session-scanner-codex-request-text'
import { decodeSessionMessage } from './session-decoded-message'
import { incompleteConversation } from './conversation-markdown-sink'
import { isKnownHarnessInjectedUserTurnText } from '../../../shared/agent-session/journal/harness-injected-user-turns'

function codexMessage(
  record: Record<string, unknown>,
  payload: Record<string, unknown>
): ConversationMarkdownTurn | null {
  const item = payload.type === 'item_completed' ? asRecord(payload.item) : payload
  if (!item) {
    return null
  }
  const role =
    item.type === 'UserMessage' || item.type === 'user_message'
      ? 'user'
      : item.type === 'AgentMessage' || item.type === 'agent_message'
        ? 'assistant'
        : item.type === 'message'
          ? item.role
          : null
  if (role !== 'user' && role !== 'assistant') {
    return null
  }
  if (record.type !== 'event_msg' && record.type !== 'response_item' && record.type !== 'message') {
    return null
  }
  const content = item.content ?? item.message
  const decoded = decodeSessionMessage(
    role,
    role === 'user' ? codexUserRequestContent(content, undefined, true) : content,
    null,
    { includeTools: false }
  )
  const text = decoded.blocks
    .flatMap((block) =>
      block.kind === 'text' &&
      !(role === 'user' && isHiddenContextOpening(block.text, block.text.search(/\S/)))
        ? [block.text]
        : []
    )
    .join('\n')
  return text.trim() && !(role === 'user' && isKnownHarnessInjectedUserTurnText(text))
    ? { role, text }
    : null
}

export async function readCodexMarkdownTurns(
  filePath: string,
  roots?: readonly string[],
  codexSources?: Parameters<typeof readCodexLocalHistory>[0]['codexSources']
): Promise<ConversationMarkdownTurn[]> {
  const turns: ConversationMarkdownTurn[] = []
  const starts: number[] = []
  let explicitTurn = false
  let previous: { message: ConversationMarkdownTurn; channels: Set<unknown> } | undefined
  await readCodexLocalHistory({
    filePath,
    roots,
    codexSources,
    maxRecordBytes: Infinity,
    visit: () => {},
    visitRecord: ({ record, paginated }) => {
      if (!record) {
        incompleteConversation()
      }
      if (!isCodexVisibleHistoryRecord(record, paginated)) {
        return
      }
      const payload = asRecord(record.payload) ?? record
      if (
        record.type === 'event_msg' &&
        (payload.type === 'task_complete' || payload.type === 'turn_aborted')
      ) {
        explicitTurn = false
        previous = undefined
        return
      }
      if (record.type === 'event_msg' && payload.type === 'task_started') {
        starts.push(turns.length)
        previous = undefined
        explicitTurn = true
        return
      }
      if (record.type === 'event_msg' && payload.type === 'thread_rolled_back') {
        const count = payload.num_turns
        if (typeof count !== 'number' || !Number.isSafeInteger(count) || count < 0) {
          throw new Error('Invalid Codex rollback.')
        }
        const discarded = starts.splice(Math.max(0, starts.length - count))
        if (discarded.length) {
          turns.length = discarded[0]
        }
        explicitTurn = false
        previous = undefined
        return
      }
      const message = codexMessage(record, payload)
      if (!message) {
        return
      }
      // Legacy rollouts echo the same utterance as a response item and a UI event.
      const channel = record.type === 'event_msg' ? payload.type : record.type
      if (
        previous &&
        !previous.channels.has(channel) &&
        previous.message.role === message.role &&
        previous.message.text === message.text
      ) {
        previous.channels.add(channel)
        return
      }
      if (!explicitTurn && message.role === 'user') {
        starts.push(turns.length)
      }
      turns.push(message)
      previous = { message, channels: new Set([channel]) }
    }
  })
  return turns
}
