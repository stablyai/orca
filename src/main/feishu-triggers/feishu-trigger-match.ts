import {
  FEISHU_MESSAGE_ID,
  FEISHU_THREAD_ID,
  FEISHU_USER_ID,
  isFeishuTrigger,
  type AutomationFeishuTrigger
} from '../../shared/automation-feishu-triggers'
import {
  MAX_AUTOMATION_EVENT_TEXT_LENGTH,
  type AutomationRunEvent
} from '../../shared/automation-event-triggers'
import type { Automation } from '../../shared/automations/automation-definition'
import type { Bot } from '../../shared/bot-types'
import type { FeishuAccount, FeishuFeed, FeishuMessage } from './feishu-lark-cli'

export type FeishuAutomation = Pick<Automation, 'id' | 'enabled' | 'bot' | 'on'>
export type FeishuBot = Pick<Bot, 'id' | 'feishu'>
export type FeishuTarget = {
  automationId: string
  botId: string
  rule: AutomationFeishuTrigger
  profile?: string
}

export function feishuTargets(
  automations: readonly FeishuAutomation[],
  bots: readonly FeishuBot[]
): FeishuTarget[] {
  const on = new Map(bots.filter((bot) => bot.feishu).map((bot) => [bot.id, bot]))
  return automations.flatMap((automation) => {
    const bot = automation.bot && on.get(automation.bot.botId)
    if (!automation.enabled || !bot) {
      return []
    }
    return (automation.on ?? []).filter(isFeishuTrigger).map((rule) => ({
      automationId: automation.id,
      botId: bot.id,
      rule,
      profile: rule.account ?? (typeof bot.feishu === 'string' ? bot.feishu : undefined)
    }))
  })
}

export function feishuFeeds(rule: AutomationFeishuTrigger): FeishuFeed[] {
  if (rule.event !== 'message') {
    return [{ kind: rule.event }]
  }
  const subject = rule.subject
  return (rule.in ?? []).map((chatId) =>
    subject ? { kind: 'thread', id: subject, chatId } : { kind: 'chat', id: chatId }
  )
}

function rootId(message: FeishuMessage): string | undefined {
  return [message.root_id, message.parent_id].find((id) => id && FEISHU_MESSAGE_ID.test(id))
}

// Text and post payloads use the same text field at different depths.
function textParts(value: unknown, depth = 0): string[] {
  if (depth >= 10 || !value || typeof value !== 'object') {
    return []
  }
  if ('text' in value && typeof value.text === 'string') {
    return [value.text]
  }
  return Object.values(value).flatMap((child) => textParts(child, depth + 1))
}

export function feishuMessageText(message: FeishuMessage): string {
  try {
    const body: unknown = JSON.parse(message.body?.content ?? '')
    return textParts(body).join(' ')
  } catch {
    return ''
  }
}

export function matchesFeishuMessage(
  rule: AutomationFeishuTrigger,
  message: FeishuMessage,
  account: FeishuAccount,
  text: string
): boolean {
  const sender = message.sender
  if (
    message.deleted ||
    sender?.sender_type !== 'user' ||
    !FEISHU_USER_ID.test(sender.id) ||
    (rule.event !== 'mentioned' && sender.id === account.ownerId) ||
    (rule.in?.length && !rule.in.includes(message.chat_id)) ||
    (rule.from?.length && !rule.from.includes(sender.id)) ||
    (rule.textContains && !text.toLowerCase().includes(rule.textContains.toLowerCase()))
  ) {
    return false
  }
  switch (rule.event) {
    case 'mentioned':
      return message.mentions?.some(({ id }) => id === account.ownerId) ?? false
    case 'direct_message':
      return true
    case 'message':
      return rule.subject
        ? [message.thread_id, rootId(message), message.message_id].includes(rule.subject)
        : rootId(message) === undefined
  }
}

function messageLink(message: FeishuMessage, account: FeishuAccount): string {
  const host = account.brand === 'lark' ? 'applink.larksuite.com' : 'applink.feishu.cn'
  const thread = message.thread_id
  const position = message.thread_message_position
  if (thread && FEISHU_THREAD_ID.test(thread) && position && /^\d+$/.test(position)) {
    const params = new URLSearchParams({
      openthreadid: thread,
      openchatid: message.chat_id,
      open_thread_id: thread,
      open_chat_id: message.chat_id,
      thread_position: position
    })
    return `https://${host}/client/thread/open?${params}`
  }
  const params = new URLSearchParams({ openChatId: message.chat_id })
  if (message.message_position && /^\d+$/.test(message.message_position)) {
    params.set('position', message.message_position)
  }
  return `https://${host}/client/chat/open?${params}`
}

export function feishuRunEvent(
  target: FeishuTarget,
  message: FeishuMessage,
  account: FeishuAccount,
  text: string
): AutomationRunEvent {
  const { rule } = target
  const thread =
    rule.subject || rule.event === 'mentioned'
      ? message.thread_id && FEISHU_THREAD_ID.test(message.thread_id)
        ? message.thread_id
        : (rootId(message) ?? rule.subject)
      : undefined
  const chat = `feishu:${message.chat_id}`
  return {
    triggerId: rule.id,
    source: 'feishu',
    event: rule.event,
    key: `feishu:${account.appId}:${message.message_id}`,
    subject: thread ? `${chat}:thread:${thread}` : chat,
    occurredAt: message.create_time,
    actor: message.sender?.sender_name,
    actorId: message.sender?.id,
    url: messageLink(message, account),
    text: text.slice(0, MAX_AUTOMATION_EVENT_TEXT_LENGTH)
  }
}
