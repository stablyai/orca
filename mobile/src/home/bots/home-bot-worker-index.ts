import { chatPaneKey } from '../../../../src/shared/agent-session/view/chat-pane-address'
import { getBotWorkerWorktrees } from '../../../../src/shared/bots/workspaces/bot-homes'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../src/shared/execution-host/execution-host'
import { getWorktreeHostIdentity } from '../../../../src/shared/worktree/host-qualified-identity'
import {
  asTopLevel,
  byStatusThenRecent,
  everyRow,
  hostAgents,
  type AgentListInput,
  type AgentListRow
} from '../../agents/agent-list-rows'
import { botHomeWorktreeId } from '../../bots/core/host-bots-read'
import { lazyHostBotLineage } from '../../bots/work/host-bot-worker-lines'
import type { HomeBotRow } from './home-bot-row-views'
import type { HomeComputerEntry } from './home-computer-record'
import type { HostWorktreeInfo } from '../../worktree/catalog/home-worktree-info'
import { resolveWorktreeHostId } from '../../worktree/row-presentation/worktree-host-context-labels'
import type { Worktree } from '../../worktree/workspace-list/workspace-list-types'

const NO_REPO_HOSTS: ReadonlyMap<string, ExecutionHostId> = new Map()

export type BotWorkerItem = Readonly<{
  /** Stable key: workspace-scoped key for child worker workspaces, or `worker.key` for bot-home side chats. */
  key: string
  /** Stable worker display name (`worktree.displayName` > `entry.workspaceName`; `worker.title` only for Bot Home side chats). */
  displayName: string
  /** Representative AgentListRow (most active / most recent in the workspace) used for `onOpen` and `agentType`. */
  worker: AgentListRow
}>

/**
 * Shared worker-indexing engine mapping each parent Bot row key to its child Worker rows.
 * Uses:
 * 1) `botOwner` stamps on non-archived, non-botHome worktrees (exact installationId+botId or host-scoped botId)
 * 2) Official `lazyHostBotLineage` + `getBotWorkerWorktrees` descendant worktrees under each bot home
 * 3) In-home child sessions / subagents while excluding every Bot's own main Home Chat pane
 * 4) `parentPaneKey` / `activity.childOf` pointing to a known bot pane
 *
 * Guarantees:
 * - Every Bot's main Home Chat is strictly excluded.
 * - Independent peer Bots in `botRows` are NEVER merged into another Bot's worker list.
 */
function indexWorkersByBotKey(params: {
  botRows: readonly HomeBotRow[]
  agents: readonly AgentListRow[]
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  routes?: readonly HomeComputerEntry[]
}): ReadonlyMap<string, readonly BotWorkerItem[]> {
  const { botRows, agents, worktreeInfo, routes = [] } = params
  if (botRows.length === 0 || agents.length === 0) {
    return new Map()
  }

  const installOfComputerKey = new Map<string, string>()
  for (const route of routes) {
    if (route.installationId) {
      installOfComputerKey.set(route.key, route.installationId)
    }
  }

  type BotRow = Extract<HomeBotRow, { kind: 'bot' }>
  const botByKey = new Map<string, BotRow>()
  const botByScopedId = new Map<string, BotRow>()
  const botByInstallAndId = new Map<string, BotRow>()
  const botsByPairedHost = new Map<string, BotRow[]>()
  const botHomeWorktreeToBotKey = new Map<string, string>()
  const botHomeChatPaneKeys = new Set<string>()

  for (const row of botRows) {
    if (row.kind !== 'bot') {
      continue
    }
    botByKey.set(row.key, row)
    botByScopedId.set(`${row.pairedHostId}\0${row.executionHost}\0${row.bot.id}`, row)
    const homeId = botHomeWorktreeId(row.bot)
    botHomeWorktreeToBotKey.set(`${row.pairedHostId}\0${row.executionHost}\0${homeId}`, row.key)
    if (row.bot.chatSessionId) {
      botHomeChatPaneKeys.add(
        `${row.pairedHostId}\0${row.executionHost}\0${chatPaneKey(row.bot.chatSessionId)}`
      )
    }
    const installId = installOfComputerKey.get(row.computerKey)
    if (installId) {
      botByInstallAndId.set(`${installId}\0${row.bot.id}`, row)
    }
    const bucket = botsByPairedHost.get(row.pairedHostId)
    if (bucket) {
      bucket.push(row)
    } else {
      botsByPairedHost.set(row.pairedHostId, [row])
    }
  }

  if (botByKey.size === 0) {
    return new Map()
  }

  const workerWorktreeToBotKey = new Map<string, string>()
  const worktreeDisplayNameByKey = new Map<string, string>()
  const botPaneToBotKey = new Map<string, string>()

  const hostOf = (wt: Worktree): ExecutionHostId => resolveWorktreeHostId(wt, NO_REPO_HOSTS)

  const resolveBotForOwner = (
    pairedHostId: string,
    wtExecHost: ExecutionHostId,
    owner: { installationId: string; botId: string }
  ): BotRow | undefined =>
    botByInstallAndId.get(`${owner.installationId}\0${owner.botId}`) ??
    botByScopedId.get(`${pairedHostId}\0${wtExecHost}\0${owner.botId}`)

  for (const [pairedHostId, info] of Object.entries(worktreeInfo)) {
    const baseRows = info.rows ?? []
    let rows: readonly Worktree[] = baseRows
    if (info.wslWorkspaces && info.wslWorkspaces.length > 0) {
      const seen = new Set(baseRows.map((wt) => `${hostOf(wt)}\0${wt.worktreeId}`))
      const extra: Worktree[] = []
      for (const wslHost of info.wslWorkspaces) {
        for (const wt of wslHost.rows) {
          const tagged = wt.hostId === wslHost.hostId ? wt : { ...wt, hostId: wslHost.hostId }
          const key = `${hostOf(tagged)}\0${tagged.worktreeId}`
          if (!seen.has(key)) {
            seen.add(key)
            extra.push(tagged)
          }
        }
      }
      if (extra.length > 0) {
        rows = [...baseRows, ...extra]
      }
    }
    const hostBots = botsByPairedHost.get(pairedHostId) ?? []
    const botHomeWorktreeKeys = new Set<string>()
    for (const wt of rows) {
      const wtKey = `${pairedHostId}\0${hostOf(wt)}\0${wt.worktreeId}`
      const trimmedDisplayName = wt.displayName?.trim()
      if (trimmedDisplayName) {
        worktreeDisplayNameByKey.set(wtKey, trimmedDisplayName)
      }
      if (wt.botHome === true) {
        botHomeWorktreeKeys.add(wtKey)
      }
    }

    // 1) Stamped `botOwner` worktrees (non-archived, unreleased, and never another Bot's home)
    for (const wt of rows) {
      if (wt.isArchived === true || wt.botHome === true || !wt.botOwner || wt.botOwner.released) {
        continue
      }
      const wtExecHost = hostOf(wt)
      const mapKey = `${pairedHostId}\0${wtExecHost}\0${wt.worktreeId}`
      if (botHomeWorktreeToBotKey.has(mapKey)) {
        continue
      }
      const ownerBot = resolveBotForOwner(pairedHostId, wtExecHost, wt.botOwner)
      if (ownerBot) {
        workerWorktreeToBotKey.set(mapKey, ownerBot.key)
      }
    }

    // 2) Official lineage descendants under each local bot home worktree
    if (rows.length > 0 && hostBots.length > 0) {
      const ownInstallId =
        routes.find(
          (r) =>
            r.pairedHostId === pairedHostId &&
            r.executionHost === LOCAL_EXECUTION_HOST_ID &&
            r.installationId
        )?.installationId ?? undefined
      const localHomes = new Map<string, Worktree>()
      for (const wt of rows) {
        if (hostOf(wt) === LOCAL_EXECUTION_HOST_ID) {
          localHomes.set(wt.worktreeId, wt)
        }
      }
      const lineageOf = lazyHostBotLineage(
        rows,
        ownInstallId ? { ownInstallationId: ownInstallId, servers: [] } : undefined,
        hostOf,
        new Map([[LOCAL_EXECUTION_HOST_ID, info.workspaceLineage ?? {}]]),
        hostBots.length
      )
      for (const botRow of hostBots) {
        if (botRow.executionHost !== LOCAL_EXECUTION_HOST_ID) {
          continue
        }
        const homeId = botHomeWorktreeId(botRow.bot)
        const homeWt = localHomes.get(homeId)
        if (!homeWt) {
          continue
        }
        const lineage = lineageOf()
        const { childWorktrees, lineageChildrenByParentIdentity } = getBotWorkerWorktrees(
          { id: botRow.bot.folderWorkspaceId, executionHostId: LOCAL_EXECUTION_HOST_ID },
          lineage.childrenByParentIdentity,
          lineage.stampsFor({
            botId: botRow.bot.id,
            hostId: LOCAL_EXECUTION_HOST_ID,
            installationId: ownInstallId
          })
        )
        const seen = new Set<string>()
        const queue = [...childWorktrees]
        for (let i = 0; i < queue.length; i += 1) {
          const workerWt = queue[i]!
          const identity = getWorktreeHostIdentity(workerWt)
          if (seen.has(identity)) {
            continue
          }
          seen.add(identity)
          const mapKey = `${pairedHostId}\0${workerWt.hostId}\0${workerWt.id}`
          // Never traverse into or claim an independent peer Bot's home worktree.
          if (botHomeWorktreeToBotKey.has(mapKey) || botHomeWorktreeKeys.has(mapKey)) {
            continue
          }
          if (!workerWorktreeToBotKey.has(mapKey)) {
            workerWorktreeToBotKey.set(mapKey, botRow.key)
          }
          for (const nested of lineageChildrenByParentIdentity.get(identity) ?? []) {
            queue.push(nested)
          }
        }
      }
    }

    // Seed known bot panes from `info.agents`
    for (const entry of info.agents ?? []) {
      if (!entry.bot?.id) {
        continue
      }
      const execHost = entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID
      const botRow = botByScopedId.get(`${pairedHostId}\0${execHost}\0${entry.bot.id}`)
      if (botRow) {
        botPaneToBotKey.set(`${pairedHostId}\0${execHost}\0${entry.agent.paneKey}`, botRow.key)
      }
    }
  }

  // Also seed known bot panes from `agents` in case `worktreeInfo[host].agents` was omitted.
  for (const agent of agents) {
    if (!agent.entry.bot?.id) {
      continue
    }
    const execHost = agent.entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID
    const botRow = botByScopedId.get(`${agent.hostId}\0${execHost}\0${agent.entry.bot.id}`)
    if (botRow) {
      botPaneToBotKey.set(`${agent.hostId}\0${execHost}\0${agent.entry.agent.paneKey}`, botRow.key)
    }
  }

  const grouped = new Map<string, AgentListRow[]>()
  const seenPerBot = new Map<string, Set<string>>()

  const pushWorker = (botKey: string, agent: AgentListRow): void => {
    let seen = seenPerBot.get(botKey)
    if (!seen) {
      seen = new Set<string>()
      seenPerBot.set(botKey, seen)
    }
    if (seen.has(agent.key)) {
      return
    }
    seen.add(agent.key)
    const list = grouped.get(botKey)
    if (list) {
      list.push(agent)
    } else {
      grouped.set(botKey, [agent])
    }
  }

  for (const agent of agents) {
    const execHost = agent.entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID
    const scopedPane = `${agent.hostId}\0${execHost}\0${agent.entry.agent.paneKey}`
    if (botHomeChatPaneKeys.has(scopedPane)) {
      continue
    }

    const parentPane =
      (agent.entry.agent.activity?.listed === true ? agent.entry.agent.activity.childOf : null) ??
      agent.entry.agent.parentPaneKey

    const explicitBot = agent.entry.bot?.id
      ? botByScopedId.get(`${agent.hostId}\0${execHost}\0${agent.entry.bot.id}`)
      : undefined
    if (explicitBot) {
      const homeChatPane = explicitBot.bot.chatSessionId
        ? chatPaneKey(explicitBot.bot.chatSessionId)
        : null
      if (homeChatPane && agent.entry.agent.paneKey === homeChatPane) {
        continue
      }
      const wtBotKey = workerWorktreeToBotKey.get(
        `${agent.hostId}\0${execHost}\0${agent.entry.worktreeId}`
      )
      if (wtBotKey === explicitBot.key) {
        pushWorker(explicitBot.key, agent)
        continue
      }
      const parentBotKey = parentPane
        ? botPaneToBotKey.get(`${agent.hostId}\0${execHost}\0${parentPane}`)
        : undefined
      if (parentBotKey && parentBotKey !== explicitBot.key) {
        // Independent peer Bot spawned by another Bot: never merge peer Bots together.
        continue
      }
      if (!homeChatPane && !parentPane) {
        // Without a known chatSessionId or explicit parent link, treat this as the bot's own main chat.
        continue
      }
      pushWorker(explicitBot.key, agent)
      continue
    }

    const wtBotKey = workerWorktreeToBotKey.get(
      `${agent.hostId}\0${execHost}\0${agent.entry.worktreeId}`
    )
    if (wtBotKey) {
      pushWorker(wtBotKey, agent)
      continue
    }

    if (parentPane) {
      const parentBotKey = botPaneToBotKey.get(`${agent.hostId}\0${execHost}\0${parentPane}`)
      if (parentBotKey) {
        pushWorker(parentBotKey, agent)
      }
    }
  }

  const result = new Map<string, BotWorkerItem[]>()
  for (const [botKey, rawList] of grouped) {
    // Sort first so the most active / most recent AgentListRow wins for each deduplicated workspace.
    rawList.sort(byStatusThenRecent)
    const botRow = botByKey.get(botKey)
    const homeWorktreeId = botRow ? botHomeWorktreeId(botRow.bot) : null
    const seenWorkspaces = new Set<string>()
    const items: BotWorkerItem[] = []

    for (const agent of rawList) {
      const execHost = agent.entry.executionHost?.id ?? LOCAL_EXECUTION_HOST_ID
      const worktreeId = agent.entry.worktreeId
      const wsKey = `${agent.hostId}\0${execHost}\0${worktreeId}`
      const isHomeSideChat =
        botRow !== undefined &&
        agent.hostId === botRow.pairedHostId &&
        execHost === botRow.executionHost &&
        worktreeId === homeWorktreeId

      if (!isHomeSideChat && worktreeId.length > 0) {
        if (seenWorkspaces.has(wsKey)) {
          continue
        }
        seenWorkspaces.add(wsKey)
        const displayName =
          worktreeDisplayNameByKey.get(wsKey) || agent.entry.workspaceName?.trim() || worktreeId
        items.push({ key: `ws:${wsKey}`, displayName, worker: agent })
      } else {
        const displayName =
          agent.title.trim() ||
          worktreeDisplayNameByKey.get(wsKey) ||
          agent.entry.workspaceName?.trim() ||
          ''
        items.push({ key: agent.key, displayName, worker: agent })
      }
    }

    result.set(botKey, items)
  }
  return result
}

/**
 * Map each parent Bot row key to its active child Worker rows from `activeAgents`.
 */
export function indexActiveWorkersByBotKey(params: {
  botRows: readonly HomeBotRow[]
  activeAgents: readonly AgentListRow[]
  worktreeInfo: Readonly<Record<string, HostWorktreeInfo>>
  routes?: readonly HomeComputerEntry[]
}): ReadonlyMap<string, readonly BotWorkerItem[]> {
  return indexWorkersByBotKey({
    botRows: params.botRows,
    agents: params.activeAgents,
    worktreeInfo: params.worktreeInfo,
    routes: params.routes
  })
}

/**
 * Map each parent Bot row key to ALL child Worker rows (running + idle/done) from `data.agentList`.
 * Reuses Bot ownership, workspace lineage, home side-chat, and parent-pane matching while
 * strictly excluding every Bot's main Home Chat and keeping independent peer Bots separate.
 */
export function indexAllWorkersByBotKey(params: {
  botRows: readonly HomeBotRow[]
  agentList: AgentListInput
  routes?: readonly HomeComputerEntry[]
}): ReadonlyMap<string, readonly BotWorkerItem[]> {
  const { botRows, agentList, routes } = params
  if (botRows.length === 0 || agentList.hosts.length === 0) {
    return new Map()
  }
  const allAgents = agentList.hosts.flatMap((host) =>
    everyRow(hostAgents(agentList, host.id).roots).map(asTopLevel)
  )
  return indexWorkersByBotKey({
    botRows,
    agents: allAgents,
    worktreeInfo: agentList.worktreeInfo,
    routes
  })
}
