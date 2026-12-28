import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import type { HomeBotFolder, HomeBotFolderSource } from './home-bot-folders'
import { homeBotPlaces, homeComputers, type HomeBotPlaces } from './home-bot-pins'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeComputerEntry } from './home-computer-record'

export { indexActiveWorkersByBotKey, indexAllWorkersByBotKey } from './home-bot-worker-index'

export type BotAttentionTier = 'need_you' | 'working' | 'unread' | 'asleep' | 'idle'

export const DEFAULT_RECENT_UPDATES_WINDOW_MS = 24 * 60 * 60 * 1000
export const DEFAULT_DORMANT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000

const TIER_RANK: Record<BotAttentionTier, number> = {
  need_you: 0,
  working: 1,
  unread: 2,
  idle: 3,
  asleep: 4
}

/**
 * Mutually exclusive attention classifier aligned 1:1 with `MobileHomeBotFace.tsx`:
 * need_you > working > unread > asleep > idle.
 */
export function classifyBotRowTier(
  row: HomeBotRow,
  askingBotIds?: ReadonlySet<string>
): BotAttentionTier {
  if (
    row.needsYou > 0 ||
    row.dot === 'permission' ||
    (row.kind === 'bot' && (askingBotIds?.has(row.bot.id) ?? false))
  ) {
    return 'need_you'
  }
  if (row.dot === 'working') {
    return 'working'
  }
  if (row.unread) {
    return 'unread'
  }
  if (row.offline === true || (row.kind === 'bot' && row.bot.paused)) {
    return 'asleep'
  }
  return 'idle'
}

function compareByActivityDesc(a: HomeBotRow, b: HomeBotRow): number {
  return (
    b.activityAt - a.activityAt ||
    a.title.localeCompare(b.title) ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  )
}

function dormantLastSeenAt(row: HomeBotRow): number {
  if (row.activityAt > 0) {
    return row.activityAt
  }
  return row.kind === 'bot' ? (row.bot.createdAt ?? 0) : 0
}

function compareByDormantOldestFirst(a: HomeBotRow, b: HomeBotRow): number {
  return (
    dormantLastSeenAt(a) - dormantLastSeenAt(b) ||
    a.title.localeCompare(b.title) ||
    (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
  )
}

export type UpdatesBucket = {
  /** Pure unread bots (daily reports, scheduled broadcasts, group chats) strictly excluding `need_you` and `working`. */
  unread: HomeBotRow[]
  /** All non-`need_you` rows active within `recentWindowMs` (read, unread, and working), sorted by activityAt desc. */
  recent24h: HomeBotRow[]
  /** Non-`need_you`/`working`/`unread`/non-`offline` rows inactive beyond `dormantWindowMs`, oldest first. */
  dormant7d: HomeBotRow[]
  /** Always equals `unread.length` (mutually exclusive with `need_you` and `working`). */
  unreadOnlyCount: number
}

/**
 * Unified inbox/recent selector:
 * - `need_you` rows are strictly excluded from `unread`, `recent24h`, and `dormant7d`.
 * - `unread` also strictly excludes `working` (because `classifyBotRowTier` ranks `working > unread`).
 * - `recent24h` keeps every non-`need_you` row within `recentWindowMs` so read reports remain browsable.
 * - `dormant7d` collects non-`need_you`, non-`working`, non-`unread`, non-`offline` rows whose effective
 *   last-seen timestamp (`activityAt > 0 ? activityAt : bot.createdAt ?? 0`) is 0 or older than `dormantWindowMs`,
 *   sorted oldest first (0 first) to surface stale bots for cleanup.
 */
export function selectUpdatesBucket(
  rows: readonly HomeBotRow[],
  askingBotIds: ReadonlySet<string> | undefined,
  now: number,
  recentWindowMs: number = DEFAULT_RECENT_UPDATES_WINDOW_MS,
  dormantWindowMs: number = DEFAULT_DORMANT_WINDOW_MS
): UpdatesBucket {
  const unread: HomeBotRow[] = []
  const recent24h: HomeBotRow[] = []
  const dormant7d: HomeBotRow[] = []

  for (const row of rows) {
    const tier = classifyBotRowTier(row, askingBotIds)
    if (tier === 'need_you') {
      continue
    }
    if (tier === 'unread') {
      unread.push(row)
    }
    if (row.activityAt > 0 && now - row.activityAt <= recentWindowMs) {
      recent24h.push(row)
    }
    if (tier !== 'working' && tier !== 'unread' && row.offline !== true) {
      const lastSeenAt = dormantLastSeenAt(row)
      if (lastSeenAt === 0 || now - lastSeenAt > dormantWindowMs) {
        dormant7d.push(row)
      }
    }
  }

  unread.sort(compareByActivityDesc)
  recent24h.sort(compareByActivityDesc)
  dormant7d.sort(compareByDormantOldestFirst)
  return { unread, recent24h, dormant7d, unreadOnlyCount: unread.length }
}

/**
 * Select only user-pinned Bot/group rows for Feed's top horizontal strip, in exact pin order.
 * Returns [] when there are no matching pins so the strip collapses completely (0px height).
 */
export function selectPinnedBotStripRows(
  rows: readonly HomeBotRow[],
  pinKeys: readonly string[],
  routes: readonly HomeComputerEntry[]
): HomeBotRow[] {
  if (pinKeys.length === 0 || rows.length === 0) {
    return []
  }
  const computers = homeComputers(routes)
  const places = homeBotPlaces(
    pinKeys,
    rows.map((row) => row.key),
    computers
  )
  if (places.size === 0) {
    return []
  }
  return rows
    .filter((row) => places.has(row.key))
    .sort((a, b) => (places.get(a.key)?.position ?? 0) - (places.get(b.key)?.position ?? 0))
}

/**
 * Build HomeBotFolder entries while preserving BOTH:
 * 1) host `botSidebarFolders.folders` array order, and
 * 2) Each folder's original host member `keys` order (instead of scrambling by activityAt).
 */
export function orderedHomeBotFolders({
  routes,
  rows,
  hostNames
}: HomeBotFolderSource): HomeBotFolder[] {
  const computerOf = new Map(routes.map((route) => [route.key, route.installationId ?? route.key]))
  const rowByMember = new Map<string, HomeBotRow>()
  for (const row of rows) {
    if (row.kind !== 'shared') {
      const id = row.kind === 'bot' ? row.bot.id : row.group.id
      rowByMember.set(`${computerOf.get(row.computerKey)}/${id}`, row)
    }
  }

  const own = new Map<string, HomeBotFolder>()
  const others = new Map<string, HomeBotFolder | null>()
  const memberOrderByFolder = new Map<HomeBotFolder, string[]>()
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
        hostLabel,
        pinKey: `${routeKey}\nfolder:${id}`
      }
      const orderedMembers: string[] = []
      folders.push(folder)
      memberOrderByFolder.set(folder, orderedMembers)
      for (const key of keys) {
        const slash = key.lastIndexOf('/')
        if (slash === -1) {
          continue
        }
        const computer = computerOf.get(hostBotsKey(pairedHostId, key.slice(0, slash)))
        if (computer === undefined) {
          continue
        }
        const member = `${computer}${key.slice(slash)}`
        orderedMembers.push(member)
        if (computer === desktop) {
          own.set(member, folder)
        } else {
          const held = others.get(member)
          others.set(member, held === undefined || held === folder ? folder : null)
        }
      }
    }
  }

  for (const folder of folders) {
    const orderedMembers = memberOrderByFolder.get(folder) ?? []
    const seen = new Set<string>()
    for (const member of orderedMembers) {
      const row = rowByMember.get(member)
      if (!row || seen.has(row.key)) {
        continue
      }
      const assigned = own.get(member) ?? others.get(member)
      if (assigned === folder) {
        seen.add(row.key)
        folder.keys.push(row.key)
      }
    }
  }

  return folders.filter((folder) => folder.keys.length > 0)
}

export type OrderedBotFolderEntry = {
  kind: 'folder'
  folder: HomeBotFolder & { rows: HomeBotRow[]; elsewhere: string[]; title: string }
}

export type OrderedBotRowEntry = {
  kind: 'bot'
  row: HomeBotRow
}

export type OrderedBotEntry = OrderedBotRowEntry | OrderedBotFolderEntry

/**
 * Arrange rows in strict folder order:
 * - Pinned entries (single bot, group chat, or whole folder) appear first in exact `places` order.
 * - Unpinned folders keep exact `folders` index order (NEVER sorted by `activityAt`).
 * - Members inside each folder keep exact `folder.keys` order.
 * - Asking bots remain inside their folder so project organization stays 1:1 predictable.
 * - Loose (unfoldered, unpinned) rows follow sorted by tier priority then recency.
 */
export function arrangeBotsInFolderOrder(params: {
  listedRows: readonly HomeBotRow[]
  folders: readonly HomeBotFolder[]
  places: HomeBotPlaces
  titles: ReadonlyMap<string, string>
  askingBotIds?: ReadonlySet<string>
}): {
  pinned: OrderedBotEntry[]
  folders: OrderedBotFolderEntry[]
  loose: HomeBotRow[]
  allEntries: OrderedBotEntry[]
} {
  const { listedRows, folders, places, titles, askingBotIds } = params
  const rowByKey = new Map(listedRows.map((row) => [row.key, row]))
  const folderKeySet = new Set<string>()
  const names = new Map<string, number>()
  for (const folder of folders) {
    names.set(folder.name, (names.get(folder.name) ?? 0) + 1)
  }

  const folderEntries: OrderedBotFolderEntry[] = []
  for (const folder of folders) {
    const members: HomeBotRow[] = []
    const elsewhere: string[] = []
    for (const key of folder.keys) {
      folderKeySet.add(key)
      const row = rowByKey.get(key)
      if (!row) {
        continue
      }
      if (places.has(key)) {
        elsewhere.push(titles.get(key) ?? row.title)
      } else {
        members.push(row)
      }
    }
    const isPinnedFolder = places.has(folder.pinKey)
    if (members.length === 0 && !isPinnedFolder) {
      continue
    }
    const title =
      (names.get(folder.name) ?? 0) > 1 && folder.hostLabel
        ? `${folder.name} · ${folder.hostLabel}`
        : folder.name
    folderEntries.push({
      kind: 'folder',
      folder: { ...folder, rows: members, elsewhere, title }
    })
  }

  const pinnedBots: OrderedBotRowEntry[] = []
  const loose: HomeBotRow[] = []
  for (const row of listedRows) {
    if (places.has(row.key)) {
      pinnedBots.push({ kind: 'bot', row })
    } else if (!folderKeySet.has(row.key)) {
      loose.push(row)
    }
  }

  loose.sort(
    (a, b) =>
      TIER_RANK[classifyBotRowTier(a, askingBotIds)] -
        TIER_RANK[classifyBotRowTier(b, askingBotIds)] || compareByActivityDesc(a, b)
  )

  const placeOf = (entry: OrderedBotEntry): number =>
    places.get(entry.kind === 'bot' ? entry.row.key : entry.folder.pinKey)?.position ?? 0

  const pinnedFolders = folderEntries.filter((entry) => places.has(entry.folder.pinKey))
  const unpinnedFolders = folderEntries.filter((entry) => !places.has(entry.folder.pinKey))

  const pinned: OrderedBotEntry[] = [...pinnedBots, ...pinnedFolders].sort(
    (a, b) => placeOf(a) - placeOf(b)
  )

  const allEntries: OrderedBotEntry[] = [
    ...pinned,
    ...unpinnedFolders,
    ...loose.map((row): OrderedBotRowEntry => ({ kind: 'bot', row }))
  ]

  return { pinned, folders: unpinnedFolders, loose, allEntries }
}
