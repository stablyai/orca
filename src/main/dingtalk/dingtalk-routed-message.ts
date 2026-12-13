// What a routed DingTalk message becomes for the seam: its asker, its reply target, and prompts as text.
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorPrompt } from '../../shared/connector-prompt-contract'
import type { DingTalkTarget } from './dingtalk-rest-client'
import type { DingTalkRoutedMessage } from './dingtalk-router'

export function routedTarget(routed: DingTalkRoutedMessage): DingTalkTarget {
  return routed.target.kind === 'dm'
    ? { kind: 'dm', staffId: routed.target.staffId }
    : { kind: 'group', openConversationId: routed.target.openConversationId }
}

export function buildDingTalkAsker(routed: DingTalkRoutedMessage): ConnectorAsker {
  const { message } = routed
  return {
    userId: message.senderStaffId,
    ...(message.senderNick ? { name: message.senderNick } : {}),
    role: routed.role,
    text: message.text,
    place: {
      kind: message.conversationType === 'group' ? 'channel' : 'direct_message',
      id: message.openConversationId
    },
    context: []
  }
}

/** The prompt as a text message, when it has choices someone can answer by replying. */
export function dingtalkPromptText(
  prompt: ConnectorPrompt,
  code: string,
  mention: string | null
): string | null {
  if (prompt.kind === 'unsupported' || prompt.options.length < 2) {
    return null
  }
  const question =
    prompt.kind === 'approval' ? prompt.summary || `Approve ${prompt.tool}?` : prompt.question
  const lines = prompt.options.map((option, i) => `${i + 1}. ${option.label}`)
  const reply = mention ? `@${mention} 1 ${code}` : `1 ${code}`
  return `**${question}**\n\n${lines.join('\n')}\n\nReply \`${reply}\` to choose the first, and so on.`
}
