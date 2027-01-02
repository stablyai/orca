import type { PerplexitySessionItem } from './perplexity-session-export'

// The agents' messages to each other: their text is the conversation, so it reads as text, not as a call.
const AGENT_MESSAGE_TOOLS: ReadonlySet<string> = new Set(['send_agent_mail', 'message_agent'])

function detailText(item: PerplexitySessionItem, kinds: readonly string[]): string {
  return (item.detail ?? [])
    .filter((part) => kinds.includes(part.kind))
    .map((part) => part.text)
    .join('\n')
    .trim()
}

function text(id: string, channel: 'message' | 'thought', value: string | null | undefined) {
  return value?.trim()
    ? {
        sessionUpdate: `agent_${channel}_chunk`,
        messageId: id,
        content: { type: 'text', text: value }
      }
    : undefined
}

/** One item of a worker's session as the ACP update a chat would have received for it. */
export function perplexityChildItemUpdate(
  childId: string,
  item: PerplexitySessionItem
): Record<string, unknown> | undefined {
  const id = `${childId}:${item.id}`
  const title = item.title?.trim()
  if (item.kind === 'answer_markdown') {
    return text(id, 'message', item.markdown)
  }
  if (item.kind === 'note') {
    return text(id, 'thought', item.markdown)
  }
  if (item.kind !== 'step') {
    return undefined
  }
  if (!item.tool_name) {
    return text(id, 'thought', title)
  }
  if (AGENT_MESSAGE_TOOLS.has(item.tool_name)) {
    const message = detailText(item, ['note'])
    if (message) {
      return text(id, 'message', `**${title ?? item.tool_name}**\n\n${message}`)
    }
  }
  const command = detailText(item, ['command'])
  const output = detailText(item, ['output'])
  return {
    sessionUpdate: 'tool_call',
    toolCallId: id,
    name: item.tool_name,
    title: title ?? item.tool_name,
    status: item.status === 'failed' ? 'failed' : 'completed',
    ...(command ? { rawInput: { command } } : title ? { rawInput: title } : {}),
    ...(output ? { content: [{ type: 'content', content: { type: 'text', text: output } }] } : {})
  }
}
