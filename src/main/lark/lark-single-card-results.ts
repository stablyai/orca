import {
  type LarkCard2,
  serializedCardByteLength,
  LARK_CARD_MAX_BYTES,
  truncateUtf8
} from './lark-progress-cards'
import type { LarkPendingStatusCard } from './lark-state-codec'

// 进度、确认和最终结果都保留共享卡上先前已交付的答案。
export function appendSingleCardResults(answer: LarkCard2, card: LarkPendingStatusCard, text = '') {
  const result = {
    tag: 'div',
    text: {
      tag: 'plain_text',
      content: [...(card.singleCardReplies ?? []).map((reply) => reply.text), text].join('\n\n')
    }
  }
  answer.body.elements.push(result)
  // 超过整卡预算时明确标记预览，并指明授权用户查看全文的位置。
  if (serializedCardByteLength(answer) > LARK_CARD_MAX_BYTES) {
    result.text.content = `Preview only. Open the linked Lark conversation in Orca to read the full answers.\n${truncateUtf8(
      result.text.content,
      3500
    )}`
  }
  return result.text.content
}
