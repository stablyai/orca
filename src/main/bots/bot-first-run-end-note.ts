// A bot home's note that its first run ended: left when the bot store could not take the end, so a
// restart keeps the first-run rules off until a retried store write lands.
import { join } from 'node:path'
import type { BotHomeFilesystem } from './bot-home'

/** `<bot home>/first-run-ended.json`. */
export function botFirstRunEndNotePath(folder: string): string {
  return join(folder, 'first-run-ended.json')
}

/** The bot the home's end note names, or null when it carries none it names. */
export function readBotFirstRunEndNote(
  fs: Pick<BotHomeFilesystem, 'readText'>,
  folder: string
): Promise<string | null> {
  return fs.readText(botFirstRunEndNotePath(folder)).then((text) => {
    if (text === null) {
      return null
    }
    try {
      const note: unknown = JSON.parse(text)
      const botId =
        typeof note === 'object' && note !== null && 'botId' in note ? note.botId : undefined
      return typeof botId === 'string' ? botId : null
    } catch {
      return null
    }
  })
}

/** Leaves the end note in the bot home; rejects when the write could not be made. */
export async function leaveBotFirstRunEndNote(
  fs: Pick<BotHomeFilesystem, 'replaceBytes'>,
  folder: string,
  botId: string
): Promise<void> {
  await fs.replaceBytes(
    botFirstRunEndNotePath(folder),
    Buffer.from(`${JSON.stringify({ botId }, null, 2)}\n`)
  )
}
