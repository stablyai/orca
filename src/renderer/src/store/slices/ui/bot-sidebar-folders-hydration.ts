import type { BotSidebarFolders } from '../../../../../shared/bots/bot-sidebar-folders'

let epoch = 0
let acked = 0

export function noteBotSidebarFoldersWrite(): number {
  epoch += 1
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
}): BotSidebarFolders {
  if (!args.sync) {
    return args.incoming
  }
  // Hold only while this window's save is in flight. After it settles, a broadcast is
  // authoritative even when it matches an older snapshot this window once saved.
  if (args.pending) {
    return args.local
  }
  return args.incoming
}

export function readBotSidebarFoldersHydration(): { pending: boolean } {
  return { pending: epoch !== acked }
}

export function botSidebarFoldersAfterHydration(
  source: 'startup' | 'startup-fallback' | 'sync',
  incoming: BotSidebarFolders,
  local: BotSidebarFolders
): BotSidebarFolders {
  return chooseBotSidebarFoldersOnSync({
    sync: source === 'sync',
    pending: readBotSidebarFoldersHydration().pending,
    incoming,
    local
  })
}
