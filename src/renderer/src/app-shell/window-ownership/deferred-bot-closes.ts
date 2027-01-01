import { botFolderBranch } from '@/components/bots/folders/bot-folder-clicks'
import { BOT_FOLDER_KEY } from '@/components/bots/folders/bot-folder-preference'
import type { BotFolder } from '@/components/bots/folders/bot-sidebar-folders'
import { botFolderFoldKey } from '#shared/bots/folders/bot-folder-mirror'
import { createNonSecureContextUuid } from '#shared/identifiers/non-secure-context-uuid'
import {
  MAIN_WINDOW_KEY,
  type WindowOwnershipSnapshot
} from '#shared/window-ownership/window-claims'
import { heldByBotFolder } from './bot-folder-arrivals'

const key = `${BOT_FOLDER_KEY}.deferred`
type Deferred = { id: string; branch: string; here: string[]; away: string[]; ticket?: string }
let checkpoint: string | undefined
const ticketKey = (ticket: string) => `${key}:${ticket}`

// A full session can still delete one close without rewriting the list of its siblings.
function replaceCheckpoint(records: Deferred[]): void {
  const prior: Deferred[] = checkpoint ? JSON.parse(checkpoint) : []
  const tickets = new Map(prior.map(({ id, ticket }) => [id, ticket]))
  const created: string[] = []
  for (const record of records) {
    const ticket = tickets.get(record.id)
    if (ticket) {
      record.ticket = ticket
    } else if (records.length > 1) {
      record.ticket = createNonSecureContextUuid()
      created.push(record.ticket)
    }
    tickets.delete(record.id)
  }
  const next = records.length ? JSON.stringify(records) : undefined
  if (checkpoint === next) {
    return
  }
  for (const ticket of tickets.values()) {
    if (ticket) {
      sessionStorage.removeItem(ticketKey(ticket))
    }
  }
  if (!next) {
    sessionStorage.removeItem(key)
    checkpoint = undefined
    return
  }
  try {
    for (const ticket of created) {
      sessionStorage.setItem(ticketKey(ticket), '1')
    }
    sessionStorage.setItem(key, next)
    checkpoint = next
  } catch {
    for (const ticket of created) {
      sessionStorage.removeItem(ticketKey(ticket))
    }
    // A legacy list has no independently revocable entries.
    if ([...tickets.values()].includes(undefined)) {
      sessionStorage.removeItem(key)
      checkpoint = undefined
    } else if (tickets.size) {
      checkpoint = JSON.stringify(prior.filter(({ id }) => !tickets.has(id)))
      sessionStorage.setItem(key, checkpoint)
    }
  }
}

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
    replaceCheckpoint(records)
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
    const records: Deferred[] = JSON.parse(raw)
    const home = (ws: string) => (ownerByWorkspace[ws] ?? MAIN_WINDOW_KEY) === MAIN_WINDOW_KEY
    // Ownership can hydrate before the roster. Check both the original group and other members.
    const valid = records.filter(
      ({ id, branch, here, away, ticket }) =>
        typeof id === 'string' &&
        (ticket === undefined ||
          (typeof ticket === 'string' && sessionStorage.getItem(ticketKey(ticket)) === '1')) &&
        typeof branch === 'string' &&
        Array.isArray(here) &&
        here.length > 0 &&
        here.every((ws) => typeof ws === 'string' && home(ws)) &&
        Array.isArray(away) &&
        away.every((ws) => typeof ws === 'string' && !home(ws))
    )
    checkpoint = raw
    return valid
  } catch {
    return []
  }
}
