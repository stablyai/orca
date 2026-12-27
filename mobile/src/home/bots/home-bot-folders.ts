import type { BotFolderMirror } from '../../../../src/shared/bots/folders/bot-folder-mirror'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { mobileBotAvatarSource, type MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeComputerEntry } from './home-computer-record'

/** A desktop's folder; its `keys` are Home's row keys, in the desktop's order. */
export type HomeBotFolder = BotFolderMirror['folders'][number] & {
  hostLabel: string
  pairedHostId: string
  /** Shaped as a row's key, so a pin of either resolves the same way. */
  pinKey: string
}

/** One place on a desktop's root: a folder (its `HomeBotFolder.id`), or a bot or group (its row key). */
export type HomeBotRootItem = { folder: string } | { key: string }

/** What places bots in folders, for the Bots tab to work out only while it shows. */
export type HomeBotFolderSource = {
  /** Every route, before one is chosen per computer: each desktop names a server its own way. */
  routes: readonly HomeComputerEntry[]
  rows: readonly HomeBotRow[]
  hostNames: ReadonlyMap<string, string>
}

const FOLDER_TOKEN = 'folder:'

type Chosen = { routeKey: string; pairedHostId: string; desktop: string; folders: BotFolderMirror }

/** Each computer's first answering desktop (by route order), which gives its folders and root. */
function chosenDesktops(routes: readonly HomeComputerEntry[]): Chosen[] {
  const computerOf = new Map(routes.map((route) => [route.key, route.installationId ?? route.key]))
  const desktops = new Set<string>()
  const chosen: Chosen[] = []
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
    chosen.push({ routeKey, pairedHostId, desktop, folders: answer.folders })
  }
  return chosen
}

/** Each row's paired desktop by row key, so a row a relay shows keeps the desktop's block in Manual. */
export function homeBotDesktops(source: HomeBotFolderSource): ReadonlyMap<string, string> {
  const computerOf = new Map(
    source.routes.map((route) => [route.key, route.installationId ?? route.key])
  )
  const desktopOf = new Map(
    chosenDesktops(source.routes).map(({ desktop, pairedHostId }) => [desktop, pairedHostId])
  )
  const blocks = new Map<string, string>()
  for (const row of source.rows) {
    const block = desktopOf.get(computerOf.get(row.computerKey) ?? '')
    if (row.kind !== 'shared' && block !== undefined) {
      blocks.set(row.key, block)
    }
  }
  return blocks
}

/** Every row's member id on its own computer, as a desktop writes it. */
function memberOf(computerOf: ReadonlyMap<string, string>, row: HomeBotRow): string {
  const id = row.kind === 'bot' ? row.bot.id : row.kind === 'group' ? row.group.id : ''
  return `${computerOf.get(row.computerKey)}/${id}`
}

/** Every paired desktop's folders, in Home's computer order, each with its keys in the desktop's order. A row
 *  goes where its own computer files it, else where the only other desktop does; disagreeing ones leave it out. */
export function homeBotFolders({ routes, rows, hostNames }: HomeBotFolderSource): HomeBotFolder[] {
  const computerOf = new Map(routes.map((route) => [route.key, route.installationId ?? route.key]))
  type Slot = { folder: HomeBotFolder; index: number }
  const own = new Map<string, Slot>()
  const others = new Map<string, Slot | null>()
  const folders: HomeBotFolder[] = []
  for (const { routeKey, pairedHostId, desktop, folders: mirror } of chosenDesktops(routes)) {
    const hostLabel = hostNames.get(pairedHostId) ?? ''
    for (const { id, name, folded, keys, icon, color } of mirror.folders) {
      const folder: HomeBotFolder = {
        id: `${pairedHostId}/${id}`,
        name,
        folded,
        icon,
        color,
        keys: [],
        hostLabel,
        pairedHostId,
        pinKey: `${routeKey}\nfolder:${id}`
      }
      folders.push(folder)
      keys.forEach((key, index) => {
        const slash = key.lastIndexOf('/')
        const computer = computerOf.get(hostBotsKey(pairedHostId, key.slice(0, slash)))
        if (computer === undefined) {
          return
        }
        const member = `${computer}${key.slice(slash)}`
        if (computer === desktop) {
          own.set(member, { folder, index })
        } else {
          const held = others.get(member)
          others.set(
            member,
            held === undefined || held?.folder === folder ? { folder, index } : null
          )
        }
      })
    }
  }
  const placed = new Map<HomeBotFolder, { index: number; key: string }[]>()
  for (const row of rows) {
    if (row.kind === 'shared') {
      continue
    }
    const slot = own.get(memberOf(computerOf, row)) ?? others.get(memberOf(computerOf, row))
    if (slot) {
      const list = placed.get(slot.folder) ?? []
      list.push({ index: slot.index, key: row.key })
      placed.set(slot.folder, list)
    }
  }
  for (const folder of folders) {
    folder.keys = (placed.get(folder) ?? [])
      .sort((a, b) => a.index - b.index)
      .map((entry) => entry.key)
  }
  return folders.filter((folder) => folder.keys.length > 0)
}

/** Each paired computer's root order from its chosen desktop: folders, and bots or groups by row key. A token
 *  Home has no row for keeps its place as its raw key, so the rows the root does not name still land where
 *  the desktop puts them. An older desktop that sends no root has no entry. */
export function homeBotRoots({
  routes,
  rows
}: HomeBotFolderSource): ReadonlyMap<string, HomeBotRootItem[]> {
  const computerOf = new Map(routes.map((route) => [route.key, route.installationId ?? route.key]))
  const rowByMember = new Map<string, string>()
  for (const row of rows) {
    if (row.kind !== 'shared') {
      rowByMember.set(memberOf(computerOf, row), row.key)
    }
  }
  const roots = new Map<string, HomeBotRootItem[]>()
  for (const { pairedHostId, folders } of chosenDesktops(routes)) {
    if (!folders.root) {
      continue
    }
    roots.set(
      pairedHostId,
      folders.root.map((token): HomeBotRootItem => {
        if (token.startsWith(FOLDER_TOKEN)) {
          return { folder: `${pairedHostId}/${token.slice(FOLDER_TOKEN.length)}` }
        }
        const slash = token.lastIndexOf('/')
        const computer = computerOf.get(hostBotsKey(pairedHostId, token.slice(0, slash)))
        const key =
          computer === undefined ? undefined : rowByMember.get(`${computer}${token.slice(slash)}`)
        return { key: key ?? token }
      })
    )
  }
  return roots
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
