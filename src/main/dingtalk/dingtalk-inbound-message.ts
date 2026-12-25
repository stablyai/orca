import { dingTalkRecord, dingTalkString } from './dingtalk-http'
import type { DingTalkTarget } from './dingtalk-message'

export function readDingTalkMessage(event: Record<string, unknown>) {
  const nodes = dingTalkRecord(event.content)?.richText
  const text =
    event.msgtype === 'richText' && Array.isArray(nodes)
      ? nodes
          .map((node) => dingTalkString(dingTalkRecord(node)?.text))
          .join('')
          .trim()
      : event.msgtype === 'text'
        ? dingTalkString(dingTalkRecord(event.text)?.content)?.trim()
        : undefined
  const msgId = dingTalkString(event.msgId)
  const sender = dingTalkString(event.senderStaffId)
  const conversationId = dingTalkString(event.conversationId)
  const kind =
    event.conversationType === '2' ? 'group' : event.conversationType === '1' ? 'dm' : null
  if (
    !text ||
    !msgId ||
    !sender ||
    !conversationId ||
    !kind ||
    !dingTalkString(event.chatbotCorpId) ||
    event.senderCorpId !== event.chatbotCorpId ||
    (kind === 'group' && event.isInAtList !== true)
  ) {
    return undefined
  }
  const target: DingTalkTarget = { kind, id: kind === 'dm' ? sender : conversationId }
  return { text, msgId, sender, conversationId, target }
}
