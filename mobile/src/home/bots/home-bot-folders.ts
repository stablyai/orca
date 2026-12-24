import {
  arrangeByFolders,
  type BotFolderMirror
} from '../../../../src/shared/bots/bot-folder-mirror'
import { isPinnedBotSidebarEntry } from '../../../../src/shared/bots/bot-sidebar-view'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { mobileBotAvatarSource, type MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { hostBotsKey } from '../../bots/host-bots-read'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeComputerEntry } from './home-computer-record'

/** A desktop's folder; its `keys` are Home's row keys. */
export type HomeBotFolder = BotFolderMirror['folders'][number] & { hostLabel: string }

/** What places bots in folders, for the Bots tab to work out only while it shows. */
export type HomeBotFolderSource = {
  /** Every route, before one is chosen per computer: each desktop names a server its own way. */
  routes: readonly HomeComputerEntry[]
  rows: readonly HomeBotRow[]
  hostNames: ReadonlyMap<string, string>
}

/** Every paired desktop's folders, in Home's computer order. A row goes where its own computer files it,
 *  else where the only other desktop does; two others that disagree leave it out of folders. */
export function homeBotFolders({ routes, rows, hostNames }: HomeBotFolderSource): HomeBotFolder[] {
  const computerOf = new Map(routes.map((route) => [route.key, route.installationId ?? route.key]))
  const own = new Map<string, HomeBotFolder>()
  const others = new Map<string, HomeBotFolder | null>()
  const folders: HomeBotFolder[] = []
  const desktops = new Set<string>()
  for (const { key: routeKey, pairedHostId, executionHost, answer } of routes) {
    const desktop = computerOf.get(routeKey) ?? routeKey
    if (
      executionHost !== LOCAL_EXECUTION_HOST_ID ||
      answer.kind !== 'bots' ||
      !answer.folders ||
      desktops.has(desktop)
    ) {
      continue
    }
    desktops.add(desktop)
    const hostLabel = hostNames.get(pairedHostId) ?? ''
    for (const { id, name, folded, keys, icon, color } of answer.folders.folders) {
      const folder: HomeBotFolder = {
        id: `${pairedHostId}/${id}`,
        name,
        folded,
        icon,
        color,
        keys: [],
        hostLabel
      }
      folders.push(folder)
      for (const key of keys) {
        const slash = key.lastIndexOf('/')
        const computer = computerOf.get(hostBotsKey(pairedHostId, key.slice(0, slash)))
        if (computer === undefined) {
          continue
        }
        const member = `${computer}${key.slice(slash)}`
        if (computer === desktop) {
          own.set(member, folder)
        } else {
          const held = others.get(member)
          others.set(member, held === undefined || held === folder ? folder : null)
        }
      }
    }
  }
  for (const row of rows) {
    if (row.kind !== 'shared') {
      const id = row.kind === 'bot' ? row.bot.id : row.group.id
      const member = `${computerOf.get(row.computerKey)}/${id}`
      const folder = own.get(member) ?? others.get(member)
      folder?.keys.push(row.key)
    }
  }
  return folders.filter((folder) => folder.keys.length > 0)
}

/** Pinned on its computer, whose Bots list leads with it. */
export function isPinnedHomeBotRow(row: HomeBotRow): boolean {
  return row.kind !== 'shared' && isPinnedBotSidebarEntry(row)
}

export const newestHomeBotRowFirst = (a: HomeBotRow, b: HomeBotRow) => b.activityAt - a.activityAt

/** Home's rows by place: the pinned above every folder, as on the desktop, then each folder's, then
 *  the rest. A pinned row keeps its folder, and is back in it once unpinned. A row in `asking` is
 *  listed under Needs you, so it has no place here. */
export function placeHomeBotRows(
  rows: readonly HomeBotRow[],
  folders: readonly HomeBotFolder[],
  asking?: Pick<ReadonlySet<string>, 'has'>
) {
  const rest = rows.filter((row) => !asking?.has(row.key))
  const { loose, folders: filed } = arrangeByFolders(
    rest.filter((row) => !isPinnedHomeBotRow(row)),
    { folders: [...folders] },
    (row) => row.key
  )
  // Newest first as the list under them, not Home's needs-you order: these rows show no count.
  const pinned = rest.filter(isPinnedHomeBotRow).sort(newestHomeBotRowFirst)
  return { pinned, loose, folders: filed }
}

export const HOME_FOLDER_FACES = 3

type FolderFace = { key: string; avatar: MobileBotAvatarSource }

export type HomeBotFolderSummary = {
  count: number
  hasGroup: boolean
  unread: boolean
  faces: readonly FolderFace[]
}

// Keep folded rows out of the memo comparison. Rooms without faces still count as items.
export function homeBotFolderSummary(
  rows: readonly HomeBotRow[],
  folded: boolean
): HomeBotFolderSummary {
  const shown: FolderFace[] = []
  for (const row of rows) {
    const avatar =
      row.kind === 'bot'
        ? mobileBotAvatarSource(row.bot, row.computerKey)
        : row.kind === 'shared'
          ? row.avatar
          : row.faces[0]?.avatar
    if (avatar) {
      shown.push({ key: row.key, avatar })
      if (shown.length === HOME_FOLDER_FACES) {
        break
      }
    }
  }
  return {
    count: rows.length,
    hasGroup: rows.some((row) => row.kind === 'group'),
    unread: folded && rows.some((row) => row.unread),
    faces: shown
  }
}
