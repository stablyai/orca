import type { BotRosterEntry, BotRosterFolder } from '#shared/bot-roster'
import {
  BOT_SIDEBAR_KEY_LIMIT,
  normalizeBotFolderMirror,
  type BotFolderMirror
} from '#shared/bots/folders/bot-folder-mirror'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '#shared/execution-host/execution-host'
import type { PairedBotRoster } from '../../../../../bots/hosts/paired-bot-rosters'

/** Join the owner's saved rows to the bots this call reached. Never return stored host keys. */
export function withRosterSidebar(
  listed: { bots: BotRosterEntry[]; unreachable?: { name: string }[] },
  servers: readonly PairedBotRoster[],
  mirror: BotFolderMirror | undefined
) {
  const manual = mirror?.manual
  if (!Array.isArray(manual?.order) || !Array.isArray(manual.pins)) {
    return listed
  }
  // A cut-off pin list could make a pinned bot look unpinned. Keep the flat roster authoritative.
  if (
    mirror?.foldersTruncated ||
    manual.truncated ||
    Math.max(manual.order.length, manual.pins.length) > BOT_SIDEBAR_KEY_LIMIT
  ) {
    return { ...listed, sidebarTruncated: true as const }
  }
  const bots = listed.bots.map((bot) => ({ ...bot }))
  const hosts = new Map(
    servers.map((server) => [server.server, toRuntimeExecutionHostId(server.environmentId)])
  )
  const byKey = new Map(
    bots.map((bot) => {
      const host = bot.server ? hosts.get(bot.server) : LOCAL_EXECUTION_HOST_ID
      return [`${host}/${bot.id}`, bot]
    })
  )
  const folders: BotRosterFolder[] = []
  const folderKeys = new Map(
    normalizeBotFolderMirror(mirror).folders.map((folder) => [`folder:${folder.id}`, folder])
  )
  const pins = new Set(manual.pins)
  // The sidebar puts new folders ahead of existing slots until the next full order arrives.
  const ordered = new Set(manual.order)
  const added = [...folderKeys.keys()].filter((key) => !ordered.has(key))
  const roots = new Set([...pins, ...added, ...ordered])
  // A folder move can reach the mirror before the desktop refreshes its top-level order.
  for (const [key, folder] of folderKeys) {
    if (!roots.has(key)) {
      continue
    }
    for (const member of folder.keys) {
      if (!pins.has(member)) {
        roots.delete(member)
      }
    }
  }
  let position = 0
  for (const key of roots) {
    const pinned = pins.has(key)
    const folder = folderKeys.get(key)
    if (folder) {
      const { keys, folded: _folded, ...fields } = folder
      const members: BotRosterFolder['bots'] = []
      for (const member of keys) {
        const bot = byKey.get(member)
        if (!bot || pins.has(member)) {
          continue
        }
        bot.folderId = folder.id
        bot.position = members.length
        bot.pinned = false
        members.push({ id: bot.id, ...(bot.server && { server: bot.server }) })
      }
      folders.push({ ...fields, bots: members, pinned, position: position++ })
    } else {
      const bot = byKey.get(key)
      if (bot) {
        bot.position = position++
        bot.pinned = pinned
      }
    }
  }
  return { ...listed, bots, folders }
}
