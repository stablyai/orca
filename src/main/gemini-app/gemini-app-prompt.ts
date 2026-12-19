import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionPrependedContext } from '../native-chat/agent-session-wire/providers/structured-agent-session-dispatch-input'

export function geminiAppPrompt(
  body: AgentJournalMessageItem,
  context?: AgentSessionPrependedContext
) {
  const task = body.from?.orchestration
  if (
    body.role !== 'user' ||
    body.command ||
    body.sentAs ||
    body.skills?.length ||
    body.quoted?.length ||
    body.typedBy?.by === 'device' ||
    (body.typedBy?.by === 'agent' && body.typedBy.deviceId) ||
    (body.from && task?.message !== 'task')
  ) {
    return null
  }
  const offset = context && 'blocks' in context ? context.blocks : 0
  const leading = context && 'textChars' in context ? context.textChars : 0
  if (
    !Number.isSafeInteger(offset) ||
    !Number.isSafeInteger(leading) ||
    offset < 0 ||
    leading < 0
  ) {
    return null
  }
  const blocks = body.blocks.slice(offset)
  if (blocks.length !== 1 || blocks[0].type !== 'text') {
    return null
  }
  let text = blocks[0].text.slice(leading)
  if (task?.message === 'task') {
    const prefix = `[Gemini App task ${task.dispatchId}]\n`
    if (
      !text.startsWith(prefix) ||
      body.from?.senders.some((sender) => sender.host || sender.teammate)
    ) {
      return null
    }
    text = text.slice(prefix.length)
  }
  if (!text.trim() || text.length > 64000) {
    return null
  }
  return {
    type: 'text' as const,
    text,
    ...(task?.message === 'task'
      ? { _meta: { run: task.runId, task: task.taskId, attempt: task.dispatchId } }
      : {})
  }
}
