import {
  normalizeBotSidebarFolders,
  type BotSidebarFolders
} from '../../../../../shared/bots/bot-sidebar-folders'

let epoch = 0
let acked = 0
let persisted: BotSidebarFolders | null = null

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
  const pending = readBotSidebarFoldersHydration().pending
  const chosen = chooseBotSidebarFoldersOnSync({
    sync: source === 'sync',
    pending,
    incoming,
    local
  })
  // A sync we ignore is not the saved layout. Startup and an accepted broadcast are.
  if (source !== 'sync' || !pending) {
    persisted = chosen
  }
  return chosen
}

export function resolveBotSidebarFoldersWrite(args: {
  latest: boolean
  ok: boolean
  shown: BotSidebarFolders
  persisted: BotSidebarFolders | null
  base: BotSidebarFolders
  authoritative?: BotSidebarFolders
}): { shown: BotSidebarFolders; persisted: BotSidebarFolders | null; reportFailure: boolean } {
  if (args.ok) {
    const next = normalizeBotSidebarFolders(args.authoritative ?? args.shown)
    return { shown: args.latest ? next : args.shown, persisted: next, reportFailure: false }
  }
  if (!args.latest) {
    return { shown: args.shown, persisted: args.persisted, reportFailure: false }
  }
  return { shown: args.persisted ?? args.base, persisted: args.persisted, reportFailure: true }
}

export function settleBotSidebarFoldersWrite(args: {
  written: number
  ok: boolean
  shown: BotSidebarFolders
  base: BotSidebarFolders
  authoritative?: BotSidebarFolders
}): { shown: BotSidebarFolders; reportFailure: boolean } {
  const decision = resolveBotSidebarFoldersWrite({
    latest: args.written === epoch,
    ok: args.ok,
    shown: args.shown,
    persisted,
    base: args.base,
    authoritative: args.authoritative
  })
  persisted = decision.persisted
  ackBotSidebarFoldersWrite(args.written)
  return { shown: decision.shown, reportFailure: decision.reportFailure }
}
