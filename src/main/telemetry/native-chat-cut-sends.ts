import { safe } from './bot-outcomes'
import { track } from './client'

/** One event per message an earlier process left unanswered when it ended. */
export function recordCutChatSends(cut?: { returned: number; in_doubt: number }): void {
  for (const result of ['returned', 'in_doubt'] as const) {
    for (let left = cut?.[result] ?? 0; left > 0; left -= 1) {
      safe(() => track('native_chat_send_cut', { result }))
    }
  }
}
