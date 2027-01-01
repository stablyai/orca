import type { Bot } from '#shared/bot-types'
import type {
  ConnectorStartInput,
  ConversationKey
} from '../external-conversations/external-conversation-types'
import type { ExternalConversationSeam } from '../external-conversations/external-conversation-seam'
import { deliverLocalMessage } from '../external-conversations/local-connector-admission'
import { sendMarkdownWeCom } from './wecom-prompt-format'
import type { WeComTransport } from './wecom-transport'

export type WeComAdmittedInboundInput = {
  botWid: string
  msgId: string
  senderUserId: string
  senderName?: string
  chatId: string
  kind: 'dm' | 'group'
  externalId: string
  orcaBot: Bot
  role: 'owner' | 'member'
  promptText: string
  replyRef: { account: string; bindingId?: string }
  rawText: string | null
  cleanText: string
  quotePrefix: string | undefined
  images: string[]
}

export function buildWeComStartInput(input: WeComAdmittedInboundInput): ConnectorStartInput {
  const {
    senderUserId,
    senderName,
    chatId,
    kind,
    role,
    promptText,
    replyRef,
    rawText,
    cleanText,
    quotePrefix,
    images,
    orcaBot
  } = input
  return {
    agent: orcaBot.agent,
    target: { kind: 'bot', botId: orcaBot.id },
    prompt: promptText,
    reply: replyRef,
    asker: {
      userId: senderUserId,
      ...(senderName ? { name: senderName } : {}),
      role,
      place: {
        kind: kind === 'dm' ? 'direct_message' : 'group_message',
        id: kind === 'dm' ? senderUserId : chatId
      },
      text: (rawText ?? '').trim() || cleanText || '（附件）',
      context: quotePrefix ? [{ kind: 'quoted', text: quotePrefix.replace(/^\[引用\]: /, '') }] : []
    },
    ...(images.length > 0 ? { images } : {})
  }
}

export async function deliverAdmittedWeComInbound(
  seam: ExternalConversationSeam,
  host: Parameters<typeof deliverLocalMessage>[1],
  transport: WeComTransport,
  input: WeComAdmittedInboundInput
): Promise<'completed' | 'refused' | 'unknown'> {
  const { msgId, chatId, kind, externalId } = input
  const startInput = buildWeComStartInput(input)
  const key: ConversationKey = { source: 'wecom', externalId }
  const result = await deliverLocalMessage(seam, host, key, msgId, startInput, false).catch(
    (error: unknown) => {
      console.warn('[wecom-bridge] deliverLocalMessage failed', error)
      return { outcome: 'unknown' as const, reason: 'writer_failed' as const }
    }
  )
  if (result.outcome === 'refused') {
    const sentence =
      result.reason === 'bot_paused'
        ? '机器人当前已暂停接收请求，请稍后再试。'
        : result.reason === 'delivery_backlog_full'
          ? '当前消息队列已满，请稍后再发。'
          : '消息暂时无法投递到 Orca，请稍后再试。'
    await sendMarkdownWeCom(transport, chatId, kind, sentence)
  } else if (result.outcome === 'unknown') {
    // Never silently swallow an uncertain delivery: the msgid is already deduplicated, so a
    // blind redelivery would be dropped and the sender would hear nothing.
    await sendMarkdownWeCom(
      transport,
      chatId,
      kind,
      '消息未能确认已送达，请勿重复发送；稍后可在 Orca 中查看处理结果或联系管理员。'
    )
  }
  if (result.outcome === 'refused') {
    return 'refused'
  }
  if (result.outcome === 'unknown') {
    return 'unknown'
  }
  return 'completed'
}
