import {
  arrangeByFolders,
  botFolderMirrorKeys,
  type BotFolderMirror
} from '../../../../src/shared/bots/folders/bot-folder-mirror'
import {
  botFolderId,
  botFolderKey,
  indexBotFolders
} from '../../../../src/shared/bots/folders/bot-folder-tree'
import { botSearchTextMatcher } from '../../../../src/shared/bots/sidebar/bot-sidebar-search'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { mobileBotAvatarSource, type MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeComputerEntry } from './home-computer-record'

/** A desktop's folder, with Home's row keys and host-qualified child folder keys. */
export type HomeBotFolder = Omit<BotFolderMirror['folders'][number], 'childFolderIds'> & {
  hostLabel: string
  /** Shaped as a row's key, so a pin of either resolves the same way. */
  pinKey: string
}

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
    for (const mirrored of answer.folders.folders) {
      const { id, name, folded, icon, color } = mirrored
      const folder: HomeBotFolder = {
        id: `${pairedHostId}/${id}`,
        name,
        folded,
        icon,
        color,
        keys: [],
        hostLabel,
        pinKey: `${routeKey}\nfolder:${id}`
      }
      folders.push(folder)
      for (const key of botFolderMirrorKeys(mirrored)) {
        const child = botFolderId(key)
        if (child !== undefined) {
          folder.keys.push(botFolderKey(`${pairedHostId}/${child}`))
          continue
        }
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
  const retained = new Set<HomeBotFolder>()
  for (const row of rows) {
    if (row.kind !== 'shared') {
      const id = row.kind === 'bot' ? row.bot.id : row.group.id
      const member = `${computerOf.get(row.computerKey)}/${id}`
      const folder = own.get(member) ?? others.get(member)
      if (folder) {
        folder.keys.push(row.key)
        retained.add(folder)
      }
    }
  }
  const { byId, byKey } = indexBotFolders(folders)
  for (const folder of retained) {
    const parent = byKey.get(botFolderKey(folder.id))
    if (parent) {
      retained.add(parent)
    }
  }
  return folders.flatMap((folder) =>
    retained.has(folder)
      ? [
          {
            ...folder,
            keys: folder.keys.filter((key) => {
              const child = botFolderId(key)
              const target = child === undefined ? undefined : byId.get(child)
              return child === undefined || (target !== undefined && retained.has(target))
            })
          }
        ]
      : []
  )
}

export function matchingHomeBotFolderKeys(
  folders: readonly HomeBotFolder[],
  found: (text: string) => boolean
): Set<string> {
  const pending = folders.filter(({ name }) => found(name))
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const visited = new Set<string>()
  const inFoundFolder = new Set<string>()
  while (pending.length > 0) {
    const folder = pending.pop()!
    if (visited.has(folder.id)) {
      continue
    }
    visited.add(folder.id)
    for (const key of folder.keys) {
      const childId = botFolderId(key)
      if (childId === undefined) {
        inFoundFolder.add(key)
      } else {
        const child = byId.get(childId)
        if (child) {
          pending.push(child)
        }
      }
    }
  }
  return inFoundFolder
}

export function filterHomeBotRows(
  rows: readonly HomeBotRow[],
  query: string,
  folders: readonly HomeBotFolder[]
): readonly HomeBotRow[] {
  if (query.trim() === '') {
    return rows
  }
  const found = botSearchTextMatcher(query, new Map())
  const inFoundFolder = matchingHomeBotFolderKeys(folders, found)
  return rows.filter(
    (row) => found(row.title) || found(row.hostLabel) || inFoundFolder.has(row.key)
  )
}

export function arrangeHomeBotFolders(
  rows: readonly HomeBotRow[],
  folders: readonly HomeBotFolder[],
  separate: ReadonlySet<string>
) {
  const { byId, byKey, roots } = indexBotFolders(folders)
  const pinned = new Set(folders.filter(({ pinKey }) => separate.has(pinKey)).map(({ id }) => id))
  const shown = folders.map((folder) => ({
    ...folder,
    keys: folder.keys.filter((key) => !pinned.has(botFolderId(key) ?? ''))
  }))
  const kept = new Set(pinned)
  // A pruned branch can pass its notice up to its parent. A root cannot.
  if (separate.size) {
    for (const root of roots) {
      if (separatelyListedFolderKeys(root, [], byId, separate).length) {
        kept.add(root.id)
      }
    }
  }
  return {
    ...arrangeByFolders(rows, { folders: shown }, (row) => row.key, kept),
    byId,
    byKey
  }
}

export function separatelyListedFolderKeys(
  folder: HomeBotFolder,
  children: readonly { id: string }[],
  foldersById: ReadonlyMap<string, HomeBotFolder>,
  separate: ReadonlySet<string>
): string[] {
  const shown = new Set(children.map(({ id }) => id))
  const seen = new Set([botFolderKey(folder.id)])
  const pending = folder.keys.toReversed()
  const keys: string[] = []
  while (pending.length) {
    const key = pending.pop()!
    if (seen.has(key)) {
      continue
    }
    seen.add(key)
    const child = foldersById.get(botFolderId(key) ?? '')
    const listedKey = child?.pinKey ?? key
    if (separate.has(listedKey)) {
      keys.push(listedKey)
    } else if (child && !shown.has(child.id)) {
      pending.push(...child.keys.toReversed())
    }
  }
  return keys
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
