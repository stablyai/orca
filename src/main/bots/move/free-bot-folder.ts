import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { botFolderName } from '#shared/bots/folders/bot-folder-name'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import type { BotStore } from '../core/bot-controller-store'

/** Nothing is there, not even a link that leads nowhere. */
export const isFree = (path: string) =>
  lstat(path).then(
    () => false,
    (error: unknown) => {
      // A folder that can't be read is no answer; a search for a free name would never end.
      if (!isDefinitiveAbsence(error)) {
        throw error
      }
      return true
    }
  )

export async function freeBotFolder(store: BotStore, root: string, name: string): Promise<string> {
  const slug = botFolderName(name)
  // Also the folder of a bot whose folder is missing: it is still that bot's.
  const taken = new Set(store.getBotsIncludingPending().map((bot) => bot.folder))
  let folder = slug
  for (let n = 2; taken.has(folder) || !(await isFree(join(root, folder))); n++) {
    folder = `${slug}-${n}`
  }
  return folder
}
