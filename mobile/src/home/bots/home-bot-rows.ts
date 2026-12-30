// Every paired computer's bots, and its relayed servers', as one list for Home's Bots tab.
import { LOCAL_EXECUTION_HOST_ID } from '../../../../src/shared/execution-host/execution-host'
import type { BotGroup } from '../../../../src/shared/bots/groups/bot-group'
import {
  arrangeBotSidebarEntries,
  DEFAULT_BOT_SIDEBAR_VIEW,
  normalizeBotSidebarView,
  type BotSidebarSortBy
} from '../../../../src/shared/bots/sidebar/bot-sidebar-view'
import type { BotComputerAnswer } from '../../bots/links/bot-link-host-reads'
import type { PhoneBot } from '../../bots/core/host-bots-operations'
import { hostBotsKey } from '../../bots/core/host-bots-read'
import type { Translate } from '../../i18n/mobile-i18n'
import { pairedNewBotComputers, type NewBotComputer } from '../../bots/create/new-bot-computers'
import type { KeptComputerBots } from '../../bots/hosts/kept-computer-bots'
import type { HomeBotFolderSource } from './home-bot-folders'
import type { HomeBotOwnWork } from './home-bot-own-work-query'
import {
  bestHomeRoutes,
  foldComputerRead,
  homeComputerProblem,
  keptComputerEntries,
  placeholderComputerEntry,
  type HomeComputerEntry,
  type HomeComputerProblem
} from './home-computer-record'
import type { ConnectionState } from '../../transport/connection/connection-state'
import type { HomeAgentEntry, HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { HomeComputerBots } from './home-bots-query'
import { liveComputerRows, nextRowsAgeChangeAt } from './home-bot-row-time'
import { agentsByHome, keptRows, placeKey, type HomeBotRow, type Place } from './home-bot-row-views'

export type { HomeBotRow } from './home-bot-row-views'
export { reuseUnchangedHomeBotRows } from './home-bot-row-stability'

export type HomeBots = {
  rows: readonly HomeBotRow[]
  folderSource: HomeBotFolderSource
  /** Every computer Home knows, a server two computers relay once, in Home's order, with how its
   *  answer is held: Runs on lists each, and only a live one takes a new bot. */
  computers: readonly HomeComputerEntry[]
  /** Each computer's name by its key: a paired computer's own, or its server's. */
  labels: ReadonlyMap<string, string>
  /** Each computer that lists no bots here, and why. */
  unavailable: readonly HomeBotsUnavailable[]
  /** Some computer lists its bots, even none. */
  listable: boolean
  /** A computer that may answer hasn't yet, and nothing is kept for it. */
  awaiting: boolean
  /** Each live computer's rows' last activity, by row key: what its kept copy dates dimmed rows by. */
  activityByHost: ReadonlyMap<string, Readonly<Record<string, number>>>
  /** Earliest timestamp `> input.now` at which any row could change solely from time passing. */
  nextTimeChangeAt: number
}

export type HomeBotRowsInput = {
  /** Paired computers in Home's order. */
  hosts: readonly { id: string; name: string; installationId?: string }[]
  /** Their ids as the phone lists its pairings. `hosts` follows the latest connection, which would trade
   *  computers' bots places from one launch to the next. */
  order: readonly string[]
  hostStates: Readonly<Record<string, ConnectionState>>
  /** Paired computers that answer nothing until something changes, as their Home rows say. */
  unreachableHosts: ReadonlySet<string>
  botsByHost: Readonly<Record<string, HomeComputerBots | undefined>>
  /** Each paired computer's own agents' chats and other people's work; absent unread. */
  ownWorkByHost?: Readonly<Record<string, HomeBotOwnWork>>
  /** Paired computers whose read came after their latest connect. */
  freshHosts: ReadonlySet<string>
  /** Each paired computer's last answers, from this launch or the device. */
  kept: Readonly<Record<string, KeptComputerBots | undefined>>
  /** Paired computers whose kept answers have been read off the device (or found missing). */
  hydrated: ReadonlySet<string>
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  now: number
  t: Translate
  intlLocale: string
}

/** One paired computer's rows as its own Bots list sorts them; they come in saved (Manual) order. What
 *  that list hides still shows here. */
function inDesktopOrder(rows: readonly HomeBotRow[], sortBy: BotSidebarSortBy): HomeBotRow[] {
  return arrangeBotSidebarEntries(
    rows.map((row) => ({
      kind: 'bot' as const,
      bot: {
        name: row.title,
        paused: false,
        createdAt:
          row.kind === 'bot'
            ? row.bot.createdAt
            : row.kind === 'group'
              ? row.group.createdAt
              : undefined
      },
      row
    })),
    { ...DEFAULT_BOT_SIDEBAR_VIEW, sortBy },
    ({ row }) => ({
      signal:
        row.needsYou > 0
          ? 'attention'
          : row.unread
            ? 'unread'
            : row.dot === 'working'
              ? 'working'
              : null,
      activityAt: row.activityAt,
      asleep: false
    })
  ).map(({ row }) => row)
}

/** Why a computer lists no bots on Home, for the Bots tab's lines. */
export type HomeBotsUnavailable = {
  key: string
  label: string
  reason: HomeComputerProblem
  /** A server's paired computer, whose Settings hold its Bots switch. */
  desktopLabel?: string
}

const succeeded = (entry: HomeComputerEntry): boolean =>
  entry.answer.kind === 'bots' || entry.answer.kind === 'no-capability'

const isOwnEntry = (entry: HomeComputerEntry): boolean =>
  entry.key === hostBotsKey(entry.pairedHostId)

/** Every paired computer's bots and rooms once each, a server two computers relay listed once. A
 *  computer without a fresh read shows its kept one: as it was while it may answer again, dimmed while it
 *  is offline, and never with Needs you counts. */
export function homeBotRows(input: HomeBotRowsInput): HomeBots {
  const names = new Map(input.hosts.map((host) => [host.id, host.name]))
  const unavailable: HomeBotsUnavailable[] = []
  const discoveryFailed = new Set<string>()
  let awaiting = false
  const all: HomeComputerEntry[] = []
  const placeholders = new Set<HomeComputerEntry>()
  const holdPlace = (hostId: string, mode: 'pending' | 'offline', installationId?: string) => {
    const entry = placeholderComputerEntry(hostId, mode, installationId)
    placeholders.add(entry)
    all.push(entry)
  }
  const groupsOf = new Map<string, readonly BotGroup[]>()
  const freshGroupsOf = new Map<string, readonly BotGroup[]>()
  for (const host of input.hosts) {
    const offline = input.unreachableHosts.has(host.id)
    const read = input.botsByHost[host.id]
    const last = input.kept[host.id]
    const hydrated = input.hydrated.has(host.id)
    const start = all.length
    if (input.hostStates[host.id] === 'connected' && read && input.freshHosts.has(host.id)) {
      const folded = foldComputerRead(host.id, last, read)
      if (hydrated && folded.inventoryFailed) {
        discoveryFailed.add(host.id)
      }
      // Until the device copy is in, a failed answer may yet have a kept one: show only good ones, and wait.
      all.push(...(hydrated ? folded.entries : folded.entries.filter(succeeded)))
      Object.entries(folded.groupsByKey).forEach(([key, groups]) => groupsOf.set(key, groups))
      Object.entries(read.groupsByKey).forEach(([key, groups]) => freshGroupsOf.set(key, groups))
      awaiting ||= !hydrated
    } else if (last) {
      all.push(...keptComputerEntries(last, offline ? 'offline' : 'pending', host.installationId))
      Object.entries(last.groupsByKey).forEach(([key, groups]) => groupsOf.set(key, groups))
    }
    // No answer of its own to show (none yet, a failed first read, an empty kept copy): Runs on still
    // lists the computer, Offline while it is down and Checking… while it may answer.
    if (!all.slice(start).some(isOwnEntry)) {
      const settled = offline && hydrated
      holdPlace(host.id, settled ? 'offline' : 'pending', host.installationId)
    }
  }
  // A paired computer's Bots switch off hides its servers too, as on the desktop: in the list, Runs on and
  // +. Applied before routes are chosen, so a server another computer relays keeps that route.
  const switchedOff = new Set(
    all.flatMap((entry) =>
      isOwnEntry(entry) && entry.answer.kind === 'bots' && !entry.answer.enabled
        ? [entry.pairedHostId]
        : []
    )
  )
  const eligible = all.filter(
    (entry) =>
      entry.executionHost === LOCAL_EXECUTION_HOST_ID || !switchedOff.has(entry.pairedHostId)
  )
  const freshGroupsByInstall = new Map<
    string,
    { groups: readonly BotGroup[]; bots: readonly PhoneBot[]; readAt: number }
  >()
  for (const entry of eligible) {
    const fresh = entry.mode === 'live' ? freshGroupsOf.get(entry.key) : undefined
    if (entry.installationId && fresh !== undefined) {
      const existing = freshGroupsByInstall.get(entry.installationId)
      if (!existing || entry.readAt > existing.readAt) {
        freshGroupsByInstall.set(entry.installationId, {
          groups: fresh,
          bots: entry.answer.kind === 'bots' ? entry.answer.bots : [],
          readAt: entry.readAt
        })
      }
    }
  }
  const entries = bestHomeRoutes(eligible)
  // A healthy relay can replace the desktop route, but cannot refresh its server inventory.
  const direct = new Set(entries.filter(isOwnEntry).map((entry) => entry.pairedHostId))
  for (const id of discoveryFailed) {
    if (!direct.has(id) && !switchedOff.has(id)) {
      unavailable.push({ key: hostBotsKey(id), label: names.get(id) ?? '', reason: 'discovery' })
    }
  }
  const homesByHost = new Map<string, Map<string, HomeAgentEntry[]>>()
  const homesOf = (pairedHostId: string) => {
    let homes = homesByHost.get(pairedHostId)
    if (!homes) {
      homes = agentsByHome(input.worktreeInfo[pairedHostId])
      homesByHost.set(pairedHostId, homes)
    }
    return homes
  }
  const labels = new Map<string, string>()
  const rows: HomeBotRow[] = []
  const activityByHost = new Map<string, Record<string, number>>()
  let listable = false
  let nextTimeChangeAt = Infinity
  for (const entry of entries) {
    const { pairedHostId, answer } = entry
    const own = entry.executionHost === LOCAL_EXECUTION_HOST_ID
    const hostLabel = own ? (names.get(pairedHostId) ?? '') : (entry.serverLabel ?? '')
    labels.set(entry.key, hostLabel)
    // A computer with no answer yet and nothing kept lists nothing; Runs on shows it, disabled.
    if (placeholders.has(entry)) {
      if (entry.mode === 'offline') {
        unavailable.push({ key: entry.pairedHostId, label: hostLabel, reason: 'unreachable' })
      } else {
        awaiting = true
      }
      continue
    }
    const reason = homeComputerProblem(entry, discoveryFailed.has(pairedHostId))
    if (reason) {
      unavailable.push({
        key: entry.key,
        label: hostLabel,
        reason,
        ...(own ? {} : { desktopLabel: names.get(pairedHostId) ?? '' })
      })
    }
    if (answer.kind !== 'bots' || !answer.enabled) {
      continue
    }
    listable = true
    const place: Place = {
      placeKey: placeKey(entry),
      computerKey: entry.key,
      pairedHostId,
      executionHost: entry.executionHost,
      hostLabel
    }
    const ownFreshGroups = freshGroupsOf.get(entry.key)
    const newestInstallGroups =
      entry.mode === 'live' && entry.installationId
        ? freshGroupsByInstall.get(entry.installationId)
        : undefined
    const useNewestInstall =
      newestInstallGroups !== undefined &&
      (ownFreshGroups === undefined || newestInstallGroups.readAt > entry.readAt)
    const groups = useNewestInstall
      ? newestInstallGroups.groups
      : (ownFreshGroups ?? groupsOf.get(entry.key) ?? [])
    const groupBots = useNewestInstall ? newestInstallGroups.bots : answer.bots
    const first = rows.length
    if (entry.mode !== 'live') {
      const lastActivity = input.kept[pairedHostId]?.lastActivity ?? {}
      rows.push(...keptRows(place, answer, entry, groups, lastActivity, input.now, input.t))
      if (entry.mode === 'offline') {
        nextTimeChangeAt = Math.min(nextTimeChangeAt, nextRowsAgeChangeAt(rows, first, input.now))
      }
    } else {
      const built = liveComputerRows({
        place,
        answer,
        own,
        installationId: entry.installationId,
        groups,
        groupBots,
        homes: homesOf(pairedHostId),
        worktreeInfo: input.worktreeInfo[pairedHostId],
        accessRequests: input.botsByHost[pairedHostId]?.accessRequests[entry.key],
        // Only the paired computer's own agents answered its own-work read.
        ownWork: own ? input.ownWorkByHost?.[pairedHostId] : undefined,
        now: input.now,
        t: input.t,
        intlLocale: input.intlLocale
      })
      rows.push(...built.rows)
      nextTimeChangeAt = Math.min(nextTimeChangeAt, built.nextTimeChangeAt)
    }
    // Kept rows too: a computer's next kept copy dates its offline servers' bots as they were.
    let activity = activityByHost.get(pairedHostId)
    if (!activity) {
      activity = {}
      activityByHost.set(pairedHostId, activity)
    }
    for (const row of rows.slice(first)) {
      if (row.activityAt > 0) {
        activity[row.key] = row.activityAt
      }
    }
  }
  const routes = input.order.flatMap((id) => eligible.filter((entry) => entry.pairedHostId === id))
  const ordered = input.order.flatMap((id) => {
    const own = routes.find((entry) => entry.pairedHostId === id && isOwnEntry(entry))
    const view = own?.answer.kind === 'bots' ? own.answer.view : undefined
    return inDesktopOrder(
      rows.filter((row) => row.pairedHostId === id),
      normalizeBotSidebarView(view).sortBy
    )
  })
  return {
    rows: ordered,
    folderSource: { routes, rows: ordered, hostNames: names },
    computers: entries,
    labels,
    unavailable,
    listable,
    awaiting,
    activityByHost,
    nextTimeChangeAt
  }
}

/** A stale answer can still show rows, but never authorizes creation. */
export function homeNewBotComputers(bots: HomeBots, t: Translate): NewBotComputer[] {
  const asAnswered = bots.computers.map((computer): BotComputerAnswer & { readFailed?: true } =>
    computer.mode === 'live'
      ? computer
      : {
          ...computer,
          answer: { kind: computer.mode === 'offline' ? 'unreachable' : 'unreadable' }
        }
  )
  return pairedNewBotComputers(asAnswered, (computer) => bots.labels.get(computer.key) ?? '', t)
}
