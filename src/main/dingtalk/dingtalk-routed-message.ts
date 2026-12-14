// What a routed DingTalk message becomes for the seam: its asker, its reply target, and prompts as text.
import type { ConnectorAsker } from '../../shared/connectors/connector-cloud-contract'
import type { ConnectorPrompt } from '../../shared/connector-prompt-contract'
import { randomBytes } from 'node:crypto'
import { parseDingTalkConversationExternalId } from './dingtalk-message-text'
import type { DingTalkRestClient, DingTalkTarget } from './dingtalk-rest-client'
import type { DingTalkRoutedMessage, DingTalkRouter } from './dingtalk-router'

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

/** Posts a prompt as a text message and lets the router take `1 CODE` answers for it. */
export async function postDingTalkPrompt(
  router: Pick<DingTalkRouter, 'pendingPrompt' | 'registerPrompt' | 'clearPrompt'>,
  client: DingTalkRestClient,
  externalId: string,
  prompt: ConnectorPrompt,
  mention: string | null
): Promise<void> {
  const parsed = parseDingTalkConversationExternalId(externalId)
  if (
    !parsed ||
    prompt.kind === 'unsupported' ||
    router.pendingPrompt(externalId)?.promptId === prompt.promptId
  ) {
    return
  }
  const code = randomBytes(3).toString('hex').toUpperCase()
  const text = dingtalkPromptText(prompt, code, mention)
  if (!text) {
    return
  }
  router.registerPrompt({
    clientId: parsed.clientId,
    externalId,
    promptId: prompt.promptId,
    code,
    optionIds: prompt.options.map((option) => option.id),
    ownerOnly: prompt.kind === 'approval' || prompt.raisedBy === 'orca'
  })
  const target: DingTalkTarget =
    parsed.kind === 'dm'
      ? { kind: 'dm', staffId: parsed.staffId }
      : { kind: 'group', openConversationId: parsed.openConversationId }
  await client.sendMarkdown(target, 'Needs your answer', text).catch(() => {
    router.clearPrompt(externalId, prompt.promptId)
  })
}
