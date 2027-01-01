import type { Bot } from '#shared/bot-types'
import type { ConnectorPrompt } from '#shared/connectors/connector-cloud-contract'
import { canActOnLocalConversation } from '../local-connectors/sender-role'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import type { ExternalConversationHost } from '../external-conversations/external-conversation-host'
import type { ConversationKey } from '../external-conversations/external-conversation-types'
import type { WeComInboundMessage } from './wecom-protocol'
import type { WeComTransport } from './wecom-transport'
import { chunkWeComMarkdown } from './wecom-text'

export type PendingWeComPrompt = {
  prompt: ConnectorPrompt
  raisedAt: number
  options: { id: string; label: string }[]
  takesWords: boolean
}

export function conversationTargetOf(body: {
  chattype?: string
  chatid?: string
  from?: { userid?: string }
}): { botWid: string; kind: 'dm' | 'group'; chatId: string } | null {
  const kind = body.chattype === 'single' ? 'dm' : body.chattype === 'group' ? 'group' : null
  if (!kind) {
    return null
  }
  const chatId = kind === 'dm' ? body.from?.userid : body.chatid
  return chatId ? { botWid: '', kind: kind === 'dm' ? 'dm' : 'group', chatId } : null
}

export const sendMarkdownWeCom = async (
  transport: WeComTransport,
  chatId: string,
  kind: 'dm' | 'group',
  text: string
): Promise<boolean> => {
  const chunks = chunkWeComMarkdown(text)
  for (const chunk of chunks) {
    try {
      await transport.sendMsg(chatId, kind === 'dm' ? 1 : 2, {
        msgtype: 'markdown',
        markdown: { content: chunk }
      })
    } catch {
      return false
    }
  }
  return true
}

export function formatWeComPromptText(prompt: ConnectorPrompt): string {
  const title =
    prompt.kind === 'question'
      ? prompt.question
      : prompt.kind === 'approval'
        ? `审批请求：${prompt.tool}${prompt.summary ? ` — ${prompt.summary}` : ''}`
        : prompt.text || '需要你的确认'
  const lines = [title, '']
  if (prompt.kind !== 'unsupported' && prompt.options.length > 0) {
    prompt.options.forEach((opt, i) => {
      lines.push(`${i + 1}. ${opt.label}${opt.description ? ` — ${opt.description}` : ''}`)
    })
    lines.push('')
    lines.push('回复数字序号选择对应选项。')
  } else {
    lines.push('直接回复文字进行回答。')
  }
  return lines.join('\n')
}

export async function answerPendingWeComPrompt(input: {
  pending: PendingWeComPrompt
  pendingPrompts: Map<string, PendingWeComPrompt>
  externalId: string
  key: ConversationKey
  orcaBot: Bot
  botWid: string
  credOwnerUserId: string | undefined
  senderUserId: string
  senderName?: string
  role: 'owner' | 'member'
  kind: 'dm' | 'group'
  chatId: string
  cleanText: string
  hasAttachment: boolean
  body: WeComInboundMessage
  replyRef: { account: string; bindingId?: string }
  seam: ExternalConversationSeam
  host: ExternalConversationHost
}): Promise<boolean> {
  const {
    pending,
    pendingPrompts,
    externalId,
    key,
    orcaBot,
    botWid,
    credOwnerUserId,
    senderUserId,
    senderName,
    role,
    kind,
    chatId,
    cleanText,
    hasAttachment,
    body,
    replyRef,
    seam,
    host
  } = input
  if (!canActOnLocalConversation(orcaBot, 'wecom', botWid, credOwnerUserId, senderUserId)) {
    return false
  }
  if (body.create_time !== undefined && body.create_time > 0) {
    const createdMs = body.create_time < 1e12 ? body.create_time * 1000 : body.create_time
    if (createdMs < pending.raisedAt - 5_000) {
      return false
    }
  }
  const clearIfSame = () => {
    if (pendingPrompts.get(externalId)?.prompt.promptId === pending.prompt.promptId) {
      pendingPrompts.delete(externalId)
    }
  }
  const choiceMatch = /^(\d{1,2})[.、\s]*$/.exec(cleanText.trim())
  const idx = choiceMatch ? Number(choiceMatch[1]) - 1 : -1
  const asker = {
    userId: senderUserId,
    ...(senderName ? { name: senderName } : {}),
    role,
    place: {
      kind: kind === 'dm' ? ('direct_message' as const) : ('group_message' as const),
      id: kind === 'dm' ? senderUserId : chatId
    },
    text: cleanText.trim(),
    context: []
  }
  if (idx >= 0 && idx < pending.options.length) {
    const answer = await seam
      .answer(
        host,
        key,
        pending.prompt.promptId,
        { optionId: pending.options[idx]!.id },
        { deliveryId: body.msgid, reply: replyRef, asker }
      )
      .catch(() => ({ outcome: 'unknown' as const, reason: 'writer_failed' as const }))
    if (
      answer.outcome === 'accepted' ||
      (answer.outcome === 'refused' && answer.reason === 'prompt_not_pending')
    ) {
      clearIfSame()
      return answer.outcome === 'accepted'
    }
    return false
  }
  if (pending.takesWords && cleanText.trim() && !hasAttachment && !body.quote) {
    const answer = await seam
      .answer(
        host,
        key,
        pending.prompt.promptId,
        { text: cleanText.trim() },
        { deliveryId: body.msgid, asker, reply: replyRef }
      )
      .catch(() => ({ outcome: 'unknown' as const, reason: 'writer_failed' as const }))
    if (answer.outcome === 'accepted') {
      clearIfSame()
      return true
    }
    if (answer.outcome === 'refused' && answer.reason === 'prompt_not_pending') {
      clearIfSame()
    }
  }
  return false
}
