import { persistedUIValuesEqual } from '../../../../../shared/collections/persisted-ui-equality'
import type { BotSidebarFolders } from '../../../../../shared/bots/bot-sidebar-folders'

const SENT_LIMIT = 8

let epoch = 0
let acked = 0
const sent: BotSidebarFolders[] = []

export function noteBotSidebarFoldersWrite(snapshot: BotSidebarFolders): number {
  epoch += 1
  sent.push(snapshot)
  if (sent.length > SENT_LIMIT) {
    sent.shift()
  }
  return epoch
}

/** A finished save acks only while it is still the latest edit. */
export function ackBotSidebarFoldersWrite(written: number): void {
  if (written === epoch) {
    acked = epoch
  }
}

export function chooseBotSidebarFoldersOnSync(args: {
  sync: boolean
  pending: boolean
  incoming: BotSidebarFolders
  local: BotSidebarFolders
  sent: readonly BotSidebarFolders[]
}): BotSidebarFolders {
  if (!args.sync) {
    return args.incoming
  }
  if (args.pending) {
    return args.local
  }
  const incomingIndex = lastEqualIndex(args.sent, args.incoming)
  const localIndex = lastEqualIndex(args.sent, args.local)
  // An echo of an earlier save must not replace a newer snapshot this window already sent.
  if (incomingIndex !== -1 && localIndex > incomingIndex) {
    return args.local
  }
  return args.incoming
}

export function readBotSidebarFoldersHydration(): {
  pending: boolean
  sent: readonly BotSidebarFolders[]
} {
  return { pending: epoch !== acked, sent }
}

export function botSidebarFoldersAfterHydration(
  source: 'startup' | 'startup-fallback' | 'sync',
  incoming: BotSidebarFolders,
  local: BotSidebarFolders
): BotSidebarFolders {
  const write = readBotSidebarFoldersHydration()
  return chooseBotSidebarFoldersOnSync({
    sync: source === 'sync',
    pending: write.pending,
    incoming,
    local,
    sent: write.sent
  })
}

function lastEqualIndex(list: readonly BotSidebarFolders[], value: BotSidebarFolders): number {
  for (let index = list.length - 1; index >= 0; index -= 1) {
    if (persistedUIValuesEqual(list[index], value)) {
      return index
    }
  }
  return -1
}
