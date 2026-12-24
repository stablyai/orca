import { BOT_ITEM_LIMITS } from '../../shared/bots/bot-items'
import type { BotMigrationItem } from '../../shared/bots/bot-migration-bundle'

export function migrationItemCommentChunks(
  comment: BotMigrationItem['comments'][number]
): string[] {
  const prefix = comment.authorKind === 'bot' ? '' : `[${comment.authorKind}] `
  const maxBody = BOT_ITEM_LIMITS.text - prefix.length
  const chunks: string[] = []
  for (let offset = 0; offset < Math.max(1, comment.text.length);) {
    let end = Math.min(offset + maxBody, comment.text.length)
    if ((comment.text.codePointAt(end - 1) ?? 0) > 0xffff) {
      end -= 1
    }
    const chunk = prefix + comment.text.slice(offset, end)
    if (chunk.trim()) {
      chunks.push(chunk)
    }
    offset = Math.max(end, offset + 1)
  }
  return chunks
}
