// A Telegram request's images for the turn, fetched through the bot's own Bot API client.
import type { AskerImages } from '../external-conversations/connector-asker-images'
import { collectAskerImages } from '../external-conversations/connector-asker-images'
import { parseTelegramConversationExternalId } from './telegram-addressing'
import type { TelegramBotApiClient } from './telegram-bot-api'

// A Bot API file id: URL-safe base64. The line is how prepareInboundTelegramText lists an image.
const IMAGE_LINE = /^\[image: (.+), telegram file ([A-Za-z0-9_-]{1,256})\]$/
const LISTED_LINE = /^\[(?:image: .+, telegram file [A-Za-z0-9_-]{1,256}|Attachment: .+)\]$/

export const telegramImageLine = (name: string, fileId: string): string =>
  `[image: ${name}, telegram file ${fileId}]`

/** The images a request lists, in order. Only the lines at its very end are a list: the same words
 *  typed higher up are the person's own. */
export function telegramImageFiles(text: string): { name: string; fileId: string }[] {
  const lines = text.trimEnd().split('\n')
  const files: { name: string; fileId: string }[] = []
  for (let i = lines.length - 1; i >= 0 && LISTED_LINE.test(lines[i]!); i -= 1) {
    const match = IMAGE_LINE.exec(lines[i]!)
    if (match) {
      files.unshift({ name: match[1]!, fileId: match[2]! })
    }
  }
  return files
}

export function telegramAskerImages(deps: {
  client: (telegramBotId: string) => TelegramBotApiClient | null
  store: (name: string, bytes: Buffer) => Promise<string>
  budgetMs?: number
}): AskerImages {
  return async ({ conversation, asker, later, agent, signal }) => {
    const target = parseTelegramConversationExternalId(conversation.externalId)
    const client = target ? deps.client(target.telegramBotId) : null
    const texts = [asker, ...(later ?? []).map((next) => next.asker)].flatMap((a) =>
      a ? [a.text] : []
    )
    const requests = texts.flatMap(telegramImageFiles)
    if (!client || requests.length === 0) {
      return []
    }
    return await collectAskerImages({
      requests,
      agent,
      signal,
      budgetMs: deps.budgetMs,
      store: deps.store,
      fetchOne: async ({ name, fileId }, maxBytes, bounded) => {
        const file = await client.getFile(fileId, bounded)
        if (!file.file_path || (file.file_size ?? 0) > maxBytes) {
          return null
        }
        return { name, bytes: await client.downloadFile(file.file_path, bounded, maxBytes) }
      }
    })
  }
}
