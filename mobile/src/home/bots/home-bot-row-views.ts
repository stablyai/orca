// One Home row per bot or room: drawn live from its computer's answer, or kept from its last one.
import type { BotGroup } from '../../../../src/shared/bots/groups/bot-group-schema'
import { botGroupStatusOf } from '../../../../src/shared/bots/groups/bot-group-status'
import {
  foldBotStatus,
  type BotRowStatus
} from '../../../../src/shared/bots/sidebar/bot-row-status'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import type { BotRowLine, BotRowLineChat } from '../../../../src/shared/bots/sidebar/bot-row-line'
import type { RuntimeWorktreeAgentRow } from '../../../../src/shared/worktree/catalog/runtime-worktree-contracts'
import type { WorktreeStatus } from '../../../../src/shared/worktree/row-display/worktree-status-rollup'
import { agentStatusGroup, listedAgentVerdict } from '../../agents/agent-list-rows'
import type { BotComputerAnswer } from '../../bots/links/bot-link-host-reads'
import { mobileBotGroupFaces, type MobileBotAvatarSource } from '../../bots/host-bot-row-facts'
import type { PhoneBot } from '../../bots/core/host-bots-operations'
import {
  mobileBotGroupLine,
  mobileBotRowLine,
  mobileBotRowLineText,
  mobileBotRowNeedsYou,
  readersRows
} from '../../bots/mobile-bot-row-line'
import type { BotOthersWork } from '../../../../src/shared/bots/sharing/bot-others-work'
import type { Translate } from '../../i18n/mobile-i18n'
import { botsOfflineWord } from '../../bots/host-bot-listing'
import { waitsLine } from './home-bot-row-words'
import {
  agentDotState,
  agentRowTimeAt,
  formatTimeAgo
} from '../../worktree/agent-lineage/agent-row-display'
import type { HomeAgentEntry, HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import type { BotWorkspaceLiveCounts } from '../../../../src/shared/bots/sidebar/bot-sidebar-workspaces'
import type { ConnectorAccessRequest } from '../../../../src/shared/connector-bot-access-contract'
import { hostBotWorkerCounts, lazyHostBotLineage } from '../../bots/work/host-bot-worker-lines'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'
import { resolveWorktreeHostId } from '../../worktree/row-presentation/worktree-host-context-labels'
import { composeWorktreeHostIdentity } from '../../../../src/shared/worktree/host-qualified-identity'
import type { HomeComputerEntry } from './home-computer-record'
import type { HomeSharedAgentRow } from './use-home-shared-agent-rows'

export type HomeRowBase = {
  /** Unique across computers, and the same whichever computer relays a server's bot. */
  key: string
  /** Where it runs (`placeKey`): rows that share one are on the same computer. */
  placeKey: string
  /** `hostBotsKey` of the paired computer and the computer it runs on: the route this read took. */
  computerKey: string
  pairedHostId: string
  executionHost: ExecutionHostId
  hostLabel: string
  title: string
  preview: string
  age: string | null
  unread: boolean
  /** Its Needs you count (`mobileBotRowNeedsYou`), from the facts its computer's Bots list counts:
   *  its asks, its workers', its items and the people asking. These
   *  sort it first. */
  needsYou: number
  activityAt: number
  /** Kept from before its computer went offline: dimmed, and tapping it opens the chat the phone
   *  stored, or says so. */
  offline?: true
  /** Kept while its computer may still answer: its line isn't known yet. */
  pending?: true
}

/** A bot, or a group room as the computer's Bots list shows it among its bots. */
export type HomeBotRow =
  | (HomeRowBase & {
      kind: 'bot'
      bot: PhoneBot
      dot: BotRowStatus | null
      /** What `preview` says, which a usage-limit stop takes the place of while it is quiet. */
      line: BotRowLine | null
      /** Its own side chats and group chat seats, for how a usage-limit stop is named; absent on a kept row. */
      chats?: readonly BotRowLineChat[]
      /** `preview` lists what waits on the owner. */
      asking: boolean
      /** What its line says without that list, for a list that says the asks in words instead. */
      lineText?: string
      /** Its items in Needs you, as its computer counts them; absent on a kept row. */
      itemsNeedingYou?: number
      /** The people asking it for access; absent on a kept row. */
      accessRequests?: readonly ConnectorAccessRequest[]
    })
  | HomeSharedAgentRow
  | (HomeRowBase & {
      kind: 'group'
      group: BotGroup
      faces: readonly { id: string; name: string; avatar: MobileBotAvatarSource }[]
      dot: ReturnType<typeof botGroupStatusOf>
    })

// Only visible rows parse Markdown. Names, tool output and already-plain asks are literal.
export function homeBotPreview(row: HomeBotRow, t: Translate, intlLocale: string): string {
  if (row.kind === 'bot' && row.line?.kind === 'activity' && row.line.isMessage) {
    return mobileBotRowLineText(row.line, row.activityAt, t, intlLocale)
  }
  if (row.kind === 'group' && row.group.latest && row.preview && !row.offline) {
    return mobileBotGroupLine(row.group, row.faces.length, t).text
  }
  return row.kind === 'bot' ? (row.lineText ?? row.preview) : row.preview
}

export const NO_AGENTS: readonly HomeAgentEntry[] = []
export const NO_ACCESS_REQUESTS: readonly ConnectorAccessRequest[] = []

/** One home by the host it runs on: a relayed host's worktree id can equal one of the computer's own. */
export function homeAgentsKey(executionHost: ExecutionHostId, worktreeId: string): string {
  return composeWorktreeHostIdentity(executionHost, worktreeId)
}

/** One paired computer's live agents by home (`homeAgentsKey`); a relayed host's bot homes are among them. */
export function agentsByHome(info: HostWorktreeInfo | undefined): Map<string, HomeAgentEntry[]> {
  const byHome = new Map<string, HomeAgentEntry[]>()
  for (const entry of info?.agents ?? NO_AGENTS) {
    const key = homeAgentsKey(entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID, entry.worktreeId)
    const list = byHome.get(key) ?? []
    list.push(entry)
    byHome.set(key, list)
  }
  return byHome
}

/** The computer's own live agents by pane, from `agentsByHome`: a relayed host's pane keys are its own. */
export function ownAgentsByPane(
  homes: ReadonlyMap<string, readonly HomeAgentEntry[]>
): Map<string, RuntimeWorktreeAgentRow> {
  const byPane = new Map<string, RuntimeWorktreeAgentRow>()
  for (const home of [...homes.values()].flat()) {
    if (!home.executionHost) {
      byPane.set(home.agent.paneKey, home.agent)
    }
  }
  return byPane
}

const NO_REPO_HOSTS: ReadonlyMap<string, ExecutionHostId> = new Map()

/** One paired computer's bots' own workers' counts by home worktree id, from Home's worktree read.
 *  Passes lineage stores so stamped and cross-machine workers match the phone's Bots list. */
export function workersByHome(
  info: HostWorktreeInfo | undefined,
  botCount: number,
  ownInstallationId?: string
) {
  const rows = info?.rows ?? []
  const hostOf = (row: Worktree) => resolveWorktreeHostId(row, NO_REPO_HOSTS)
  const homes = new Map(
    rows.flatMap((row) => (hostOf(row) === LOCAL_EXECUTION_HOST_ID ? [[row.worktreeId, row]] : []))
  )
  const lineageOf = lazyHostBotLineage(
    rows,
    ownInstallationId ? { ownInstallationId, servers: [] } : undefined,
    hostOf,
    new Map([[LOCAL_EXECUTION_HOST_ID, info?.workspaceLineage ?? {}]]),
    botCount
  )
  return (homeWorktreeId: string, bot: PhoneBot, others?: BotOthersWork) => {
    const home = homes.get(homeWorktreeId)
    return home && hostBotWorkerCounts(home, bot.folderWorkspaceId, lineageOf(), bot.id, others)
  }
}

/** The bot's own turn, folded as on its computer's Bots list: needs you, working, else available or paused. */
function botDot(
  rows: readonly RuntimeWorktreeAgentRow[],
  paused: boolean,
  now: number
): BotRowStatus {
  let status: WorktreeStatus = 'inactive'
  for (const agent of rows) {
    const group = agentStatusGroup(agentDotState(agent, now))
    if (group === 'needs-you') {
      return 'permission'
    }
    if (group === 'working') {
      status = 'working'
    }
  }
  return foldBotStatus(status, paused)
}

/** Where a row runs, kept apart from which paired computer reached it. */
export function placeKey(computer: BotComputerAnswer): string {
  return computer.executionHost !== LOCAL_EXECUTION_HOST_ID && computer.installationId
    ? `install:${computer.installationId}`
    : computer.key
}

export type Place = Pick<
  HomeRowBase,
  'placeKey' | 'computerKey' | 'pairedHostId' | 'executionHost' | 'hostLabel'
>

export function botRow(
  place: Place,
  answer: Extract<BotComputerAnswer['answer'], { kind: 'bots' }>,
  bot: PhoneBot,
  agents: readonly HomeAgentEntry[],
  now: number,
  /** Its workers, the people asking for access, and its own chats and others' work (`bots.chats.own`),
   *  as its computer's Bots list reads them. */
  asks: {
    workers?: BotWorkspaceLiveCounts
    access: readonly ConnectorAccessRequest[]
    own?: { chats?: readonly BotRowLineChat[]; others?: BotOthersWork }
  },
  { t, intlLocale }: { t: Translate; intlLocale: string }
): HomeBotRow {
  const accessRequests =
    asks.access.length === 0
      ? NO_ACCESS_REQUESTS
      : asks.access.filter((request) => request.botId === bot.id && request.expiresAt > now)
  const facts = {
    paused: bot.paused,
    line: {
      chatSessionId: bot.chatSessionId ?? null,
      chatStartedAt: bot.chatStartedAt,
      links: [],
      ...(asks.own?.chats ? { chats: asks.own.chats } : {}),
      waits: answer.waits[bot.id] ?? [],
      ...(asks.workers ? { workers: asks.workers } : {}),
      itemsNeedingYou: (answer.needsYou[bot.id] ?? 0) + accessRequests.length
    }
  }
  const rows = readersRows(
    agents.map((entry) => entry.agent),
    asks.own?.others
  )
  const line = mobileBotRowLine(facts, rows, now, t)
  const lineAt = line?.kind === 'activity' ? line.at : null
  const needsYou = mobileBotRowNeedsYou(facts.line, rows, now)
  // One question says itself; a count of several, or one the line can't name, says what makes it up.
  const asking = line?.kind !== 'paused' && (needsYou > 1 || line?.kind === 'needYouElsewhere')
  const lineText = line ? mobileBotRowLineText(line, now, t, intlLocale, false) : ''
  return {
    kind: 'bot',
    key: `${place.placeKey}\nbot:${bot.id}`,
    placeKey: place.placeKey,
    computerKey: place.computerKey,
    pairedHostId: place.pairedHostId,
    executionHost: place.executionHost,
    hostLabel: place.hostLabel,
    title: bot.name,
    bot,
    dot: botDot(rows, bot.paused, now),
    line,
    ...(asks.own?.chats ? { chats: asks.own.chats } : {}),
    asking,
    itemsNeedingYou: answer.needsYou[bot.id] ?? 0,
    accessRequests,
    preview: asking
      ? waitsLine(
          {
            asks: needsYou - (asks.workers?.permission ?? 0) - facts.line.itemsNeedingYou,
            access: accessRequests.length,
            workers: asks.workers?.permission ?? 0,
            items: answer.needsYou[bot.id] ?? 0
          },
          t
        )
      : lineText,
    ...(asking ? { lineText } : {}),
    age: lineAt === null ? null : formatTimeAgo(lineAt, now, t),
    unread: agents.some((entry) => listedAgentVerdict(entry.agent)?.unread === true),
    needsYou,
    activityAt: Math.max(lineAt ?? 0, ...rows.map(agentRowTimeAt))
  }
}

export function groupRow(
  place: Place,
  group: BotGroup,
  bots: readonly PhoneBot[],
  agentOf: (paneKey: string) => RuntimeWorktreeAgentRow | undefined,
  unread: boolean,
  now: number,
  t: Translate
): HomeBotRow {
  const faces = mobileBotGroupFaces(group, bots, place.computerKey)
  const line = mobileBotGroupLine(group, faces.length, t, false)
  return {
    kind: 'group',
    key: `${place.placeKey}\ngroup:${group.id}`,
    placeKey: place.placeKey,
    computerKey: place.computerKey,
    pairedHostId: place.pairedHostId,
    executionHost: place.executionHost,
    hostLabel: place.hostLabel,
    title: group.name,
    group,
    faces,
    dot: botGroupStatusOf(group, agentOf),
    preview: line.text,
    age: line.at === null ? null : formatTimeAgo(line.at, now, t),
    unread,
    needsYou: 0,
    activityAt: line.at ?? 0
  }
}

/** A computer's kept bots and rooms: no dot, no line and no Needs you; offline, dimmed with how long
 *  ago each was last active. */
export function keptRows(
  place: Place,
  answer: Extract<BotComputerAnswer['answer'], { kind: 'bots' }>,
  held: Pick<HomeComputerEntry, 'mode' | 'readFailed'>,
  groups: readonly BotGroup[],
  lastActivity: Readonly<Record<string, number>>,
  now: number,
  t: Translate
): HomeBotRow[] {
  const offline = held.mode === 'offline'
  const kept = (key: string, title: string) => {
    const at = lastActivity[key] ?? 0
    return {
      key,
      placeKey: place.placeKey,
      computerKey: place.computerKey,
      pairedHostId: place.pairedHostId,
      executionHost: place.executionHost,
      hostLabel: place.hostLabel,
      title,
      // The row adds its computer's name, so the line says why its picture is dimmed.
      preview: offline ? botsOfflineWord(t) : '',
      age: offline && at > 0 ? formatTimeAgo(at, now, t) : null,
      unread: false,
      needsYou: 0,
      activityAt: at,
      ...(offline ? { offline: true as const } : held.readFailed ? {} : { pending: true as const })
    }
  }
  const bots = answer.bots
  return [
    ...bots.map((bot): HomeBotRow => ({
      ...kept(`${place.placeKey}\nbot:${bot.id}`, bot.name),
      kind: 'bot',
      bot,
      dot: null,
      line: null,
      asking: false
    })),
    ...groups.map((group): HomeBotRow => ({
      ...kept(`${place.placeKey}\ngroup:${group.id}`, group.name),
      kind: 'group',
      group,
      faces: mobileBotGroupFaces(group, bots, place.computerKey),
      dot: null
    }))
  ]
}
