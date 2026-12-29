import { botFolderBranch } from '@/components/bots/folders/bot-folder-clicks'
import { BOT_FOLDER_KEY } from '@/components/bots/folders/bot-folder-preference'
import type { BotFolder } from '@/components/bots/folders/bot-sidebar-folders'
import { botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import { heldByBotFolder } from './bot-folder-arrivals'

const key = `${BOT_FOLDER_KEY}.deferred`
type Deferred = { id: string; branch: string; here: string[]; away: string[] }
let checkpoint: string | undefined

// Only this main window's next renderer should resume an interrupted close.
export function keepDeferredCloses(
  folders: readonly BotFolder[],
  closes: [string, Set<string>][]
): void {
  if (!closes.length && !checkpoint) {
    return
  }
  const all = heldByBotFolder(folders, true)
  const records = closes.map(([id, held]) => ({
    id,
    branch: botFolderBranch(folders, id),
    here: [...held],
    away: all.get(botFolderFoldKey(id))?.filter((ws) => !held.has(ws)) ?? []
  }))
  try {
    const next = records.length ? JSON.stringify(records) : undefined
    if (next !== checkpoint) {
      if (next) {
        sessionStorage.setItem(key, next)
      } else {
        sessionStorage.removeItem(key)
      }
      checkpoint = next
    }
  } catch {
    // Session storage may be unavailable.
  }
}

export function takeDeferredCloses({ ownerByWorkspace }: WindowOwnershipSnapshot): Deferred[] {
  try {
    const raw = sessionStorage.getItem(key)
    if (!raw) {
      return []
    }
    // Another renderer can be lost before the first lock request returns.
    checkpoint = raw
    const records: Deferred[] = JSON.parse(raw)
    const home = (ws: string) => (ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY) === MAIN_WINDOW_KEY
    // Ownership can hydrate before the roster. Check both the original group and other members.
    return records.filter(
      ({ id, branch, here, away }) =>
        typeof id === 'string' &&
        typeof branch === 'string' &&
        Array.isArray(here) &&
        here.length > 0 &&
        here.every((ws) => typeof ws === 'string' && home(ws)) &&
        Array.isArray(away) &&
        away.every((ws) => typeof ws === 'string' && !home(ws))
    )
  } catch {
    return []
  }
}
