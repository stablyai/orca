import {
  type LarkCard2,
  escapeCardHtml,
  serializedCardByteLength,
  LARK_CARD_MAX_BYTES,
  truncateUtf8
} from './lark-progress-cards'
import type { LarkPendingStatusCard } from './lark-state-codec'

// 进度、确认和最终结果都保留共享卡上先前已交付的答案。
export function appendSingleCardResults(answer: LarkCard2, card: LarkPendingStatusCard, text = '') {
  // 答案保留 Markdown，原生提及仅由已核验的独立节点生成。
  let visible = [...(card.singleCardReplies ?? []).map((reply) => reply.text), text].join('\n\n')
  const result = {
    tag: 'markdown',
    content: escapeCardHtml(visible).replace(/^#{1,6} +(.+)$/gm, '**$1**')
  }
  answer.body.elements.push(result)
  if (serializedCardByteLength(answer) > LARK_CARD_MAX_BYTES) {
    visible = `Preview only. Open the linked Lark conversation in Orca to read the full answers.\n${truncateUtf8(visible, 3500)}`
    result.content = escapeCardHtml(visible)
  }
  return visible
}
