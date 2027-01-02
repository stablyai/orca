import { lstat } from 'node:fs/promises'
import { join } from 'node:path'
import { BOT_NAME_MAX_LENGTH } from '#shared/bots/core/bot-record-schemas'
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

/** A name taken only after the decision, when it is too late to refuse, gets a number. */
export function nameHere(store: BotStore, name: string): string {
  const taken = new Set(store.getBotsIncludingPending().map((bot) => bot.name.toLowerCase()))
  let free = name
  for (let n = 2; taken.has(free.toLowerCase()); n++) {
    free = `${name.slice(0, BOT_NAME_MAX_LENGTH - 8)} ${n}`
  }
  return free
}
