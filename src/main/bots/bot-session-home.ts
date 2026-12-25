import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import { botHomeFolder, type BotHomeFilesystem } from './bot-home'

import { WORKSPACE_SESSION } from '../../shared/bots/bot-group'
export type BotHomeFiles = { soul: string | null; memory: string | null }

export async function readBotHomeFiles(
  fs: Pick<BotHomeFilesystem, 'readText'>,
  folder: string
): Promise<BotHomeFiles> {
  const [soul, memory] = await Promise.all([
    fs.readText(join(folder, 'SOUL.md')),
    fs.readText(join(folder, 'MEMORY.md'))
  ])
  return { soul, memory }
}

/** A project's files cannot supply a bot's identity, memory or tool configuration. */
export function trustedGroupBotFolder(bot: Partial<Pick<Bot, 'folder'>> | null) {
  const folder = bot?.folder
  if (!folder || folder === '.' || folder === '..' || /[\\/:]/.test(folder)) {
    throw new Error('The original bot home could not be verified.')
  }
  return botHomeFolder({ folder })
}

export function botConfigHome(bot: Partial<Pick<Bot, 'folder'>> | null, id: string, cwd: string) {
  return id.startsWith(WORKSPACE_SESSION) ? trustedGroupBotFolder(bot) : cwd
}
