// A bot's Activity, built on its execution host from the host's own facts, so every client reads the same rows.
import { selectedSavedAccount } from '../../providers/accounts/selected-saved-account'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentStatusOrchestrationContext } from '#shared/agent-status/contracts/agent-status-types'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Bot } from '#shared/bot-types'
import {
  BOT_ACTIVITY_COMPLETED_LIMIT,
  buildBotActivity,
  type BotActivityStatus,
  type BotRecordedWorker,
  type BotWorkerObservation
} from '#shared/bots/work/bot-activity-model'
import { worktreesUnderHomes } from './bot-handed-workspaces'
import { readLocalWorkspaceOriginChats } from '../workspaces/bot-workspace-origin-chats'
import { readPairedHandedAgents } from './bot-paired-handed-agents'
import type { BotHandedAgentObservation } from '#shared/bots/work/bot-activity-handed-agents'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { latestLiveAgentStatusRowsByPaneKey } from '#shared/agent-status/live-agent-status-rows'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import type { BotUpNext } from '#shared/bots/look-around/bot-look-around'
import { lookAroundUpNext } from '../look-around/bot-look-around-up-next'
import { lookAroundDueAt, lookAroundNextAt } from '../look-around/bot-look-around-schedule'
import { createSharedBotBuilds } from '../shared-with-me/shared-bot-builds'
import type { BotActivityRead } from '#shared/bots/work/bot-activity-schema'
import { chatPaneKey } from '#shared/agent-session/view/structured-agent-session-projection'
import { orchestrationReader } from '../../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { recordedAutomationChatNames } from '../automations/bot-chat-automation-origin'
import type { BotChatInputs } from '../chat-tree/bot-chat-tree-base'

/** The chats and panes whose Dispatches are the bot's workers. */
type BotWorkerCreators = { orcaSessionIds: string[]; paneKeys: string[] }

export type BotActivityHost = {
  bots: () => readonly Bot[]
  externalConversations: (folderWorkspaceId: string) => readonly ExternalConversationLink[]
  /** The workspace's chat tabs. */
  chatTabs: (
    workspaceId: string,
    groupId?: string
  ) => Promise<readonly { sessionId: string; title: string }[]>
  statusRows: () => readonly AgentStatusIpcPayload[]
  /** Each pane's Dispatch, which hook status rows never carry. */
  orchestrationByPaneKey?: () =>
    | Readonly<Record<string, AgentStatusOrchestrationContext>>
    | undefined
  automations: () => readonly Automation[]
  /** Each named automation's runs, newest first; one absent has none. */
  automationRuns: (
    automationIds: readonly string[]
  ) => ReadonlyMap<string, readonly AutomationRun[]>
  /** One read: every unsettled worker these created, plus their newest settled ones. */
  recordedWorkers: (creators: BotWorkerCreators) => Promise<readonly BotRecordedWorker[]>
  /** The ids of the worktrees under the bot's home: their agents work for the bot. */
  handedWorktreeIds?: (bot: Bot) => Promise<ReadonlySet<string>>
  /** Names this computer's agents as `worktree ps` does (rename, chat or live title). */
  agentNamer?: () => (row: AgentStatusIpcPayload) => string | null
  /** The agents in workspaces handed to the bot on paired computers, as those computers report them. */
  pairedHandedAgents?: (bot: Bot) => Promise<readonly BotHandedAgentObservation[]>
  /** The bot's Up next; undefined while Look around is off. */
  upNext?: (bot: Bot) => BotUpNext | undefined
  /** Origin chat sessions stamped on local workspaces under the bot's home. */
  workspaceOriginChats?: (bot: Bot, workspaceIds: ReadonlySet<string>) => Record<string, string>
  /** Whether this computer still has the workspace. */
  workspaceExists?: (worktreeId: string) => boolean
  /** Open run chats no saved run names: the name the chats tree gives each, by session id. */
  automationChats?: (inputs: BotChatInputs) => ReadonlyMap<string, string>
}

function activityStatus(row: AgentStatusIpcPayload | undefined): BotActivityStatus | null {
  return row
    ? {
        state: row.state,
        ...(row.workingMode ? { workingMode: row.workingMode } : {}),
        prompt: row.prompt,
        stateStartedAt: row.stateStartedAt,
        ...(row.toolName ? { toolName: row.toolName } : {}),
        ...(row.toolInput ? { toolInput: row.toolInput } : {}),
        ...(row.agentType !== undefined ? { agentType: row.agentType } : {}),
        updatedAt: row.receivedAt,
        ...(row.evidenceObservedAt !== undefined
          ? { evidenceObservedAt: row.evidenceObservedAt }
          : {}),
        ...(row.restoredUnconfirmed !== undefined
          ? { restoredUnconfirmed: row.restoredUnconfirmed }
          : {}),
        ...(row.structuredHost === 'owned' ? { structuredHostOwned: true as const } : {}),
        ...(row.mainAgent !== undefined ? { mainAgent: row.mainAgent } : {}),
        ...(row.claudeTaskWakeupPending !== undefined
          ? { claudeTaskWakeupPending: row.claudeTaskWakeupPending }
          : {})
      }
    : null
}

/** The automations' runs, each automation's newest first, in the automations' order. */
export function automationRuns(
  host: Pick<BotActivityHost, 'automationRuns'>,
  automations: readonly Automation[]
): AutomationRun[] {
  // Unreadable run history must not hide the rest of Activity.
  try {
    const runsByAutomation = host.automationRuns(automations.map((automation) => automation.id))
    return automations.flatMap((automation) => runsByAutomation.get(automation.id) ?? [])
  } catch (error) {
    console.error('[bots] failed to read automation runs for Activity:', error)
    return []
  }
}

/** The live status rows, each joined to its pane's Dispatch as worktree ps joins it, so a worker
 *  reads as its Dispatch and never by its preamble. Nested workers report under their parent's pane. */
export function botStatusRowsByPaneKey(
  host: Pick<BotActivityHost, 'statusRows' | 'orchestrationByPaneKey'>,
  rows = host.statusRows(),
  workspacesNeedingDispatch?: ReadonlySet<string>
): Map<string, AgentStatusIpcPayload> {
  const latest = latestLiveAgentStatusRowsByPaneKey(rows)
  if (!host.orchestrationByPaneKey || workspacesNeedingDispatch?.size === 0) {
    return latest
  }
  let orchestration: ReturnType<NonNullable<BotActivityHost['orchestrationByPaneKey']>> | null =
    null
  for (const [pane, row] of latest) {
    if (
      workspacesNeedingDispatch &&
      !(row.worktreeId && workspacesNeedingDispatch.has(row.worktreeId))
    ) {
      continue
    }
    if (orchestration === null) {
      orchestration = host.orchestrationByPaneKey()
    }
    const context = orchestration?.[pane]
    if (context) {
      latest.set(pane, { ...row, orchestration: context })
    }
  }
  return latest
}

/** The agents in workspaces handed to the bot, here and on paired computers. */
export async function readBotHandedAgents(
  host: Pick<BotActivityHost, 'handedWorktreeIds' | 'pairedHandedAgents' | 'agentNamer'>,
  bot: Bot,
  rowByPaneKey: ReadonlyMap<string, AgentStatusIpcPayload>,
  /** The workspaces under the bot's home, when the caller has read them already. */
  handedWorktreeIds?: ReadonlySet<string>
): Promise<BotHandedAgentObservation[]> {
  // A workspace handed to the bot keeps its own agents; they work for the bot without a Dispatch.
  const handed =
    handedWorktreeIds ??
    (await (host.handedWorktreeIds?.(bot) ?? Promise.resolve(new Set<string>())).catch(
      (error: unknown) => {
        console.error('[bots] failed to read handed workspaces for Activity:', error)
        return new Set<string>()
      }
    ))
  let name: ((row: AgentStatusIpcPayload) => string | null) | undefined
  // With or without another coordinator's Dispatch: the workspace is the bot's now.
  const localHanded: BotHandedAgentObservation[] = [...rowByPaneKey.values()].flatMap((row) => {
    if (!row.worktreeId || !handed.has(row.worktreeId)) {
      return []
    }
    name ??= host.agentNamer?.() ?? (() => null)
    const title = name(row)
    return [
      {
        paneKey: row.paneKey,
        entry: {
          ...activityStatus(row)!,
          ...(row.interactivePrompt ? { interactivePrompt: row.interactivePrompt } : {})
        },
        worktreeId: row.worktreeId,
        ...(row.orchestration?.taskTitle ? { taskTitle: row.orchestration.taskTitle } : {}),
        ...(title ? { title } : {})
      }
    ]
  })
  const pairedHanded = await (host.pairedHandedAgents?.(bot) ?? Promise.resolve([])).catch(
    (error: unknown) => {
      console.error('[bots] failed to read paired handed workspaces for Activity:', error)
      return []
    }
  )
  return [...localHanded, ...pairedHanded]
}

export async function readBotActivity(
  host: BotActivityHost,
  botId: string
): Promise<BotActivityRead> {
  const bot = host.bots().find((entry) => entry.id === botId)
  if (!bot) {
    throw new Error('bot_not_found')
  }
  const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
  const sessions = (await host.chatTabs(workspaceId)).map((tab) => ({
    paneKey: chatPaneKey(tab.sessionId),
    sessionId: tab.sessionId,
    label: tab.title
  }))
  // Taken before the automations are read, so a wait saved before it is in them unless it ended.
  const readAt = Date.now()
  const links = host.externalConversations(bot.folderWorkspaceId)
  const automations = host
    .automations()
    .filter((automation) => automation.workspaceId === workspaceId)
  const runs = automationRuns(host, automations)
  const automationById = new Map(automations.map((automation) => [automation.id, automation]))
  const automationChats = host.automationChats?.({ bot, workspaceId, links, automationById, runs })

  const rowByPaneKey = botStatusRowsByPaneKey(host)
  const workers: BotWorkerObservation[] = [...rowByPaneKey.values()].flatMap((row) =>
    row.orchestration
      ? [
          {
            paneKey: row.paneKey,
            orchestration: row.orchestration,
            entry: activityStatus(row),
            worktreeId: row.worktreeId ?? null
          }
        ]
      : []
  )
  const handedAgents = await readBotHandedAgents(host, bot, rowByPaneKey)

  const chatSessionIds = [
    ...sessions.map((session) => session.sessionId),
    ...runs.flatMap((run) => (run.chatSessionId ? [run.chatSessionId] : [])),
    ...(automationChats?.keys() ?? []),
    ...links.map((link) => link.sessionId)
  ]
  const creators: BotWorkerCreators = {
    orcaSessionIds: [...new Set(chatSessionIds)],
    paneKeys: [
      ...new Set([
        ...chatSessionIds.map(chatPaneKey),
        ...runs.flatMap((run) => (run.terminalPaneKey ? [run.terminalPaneKey] : []))
      ])
    ]
  }
  // Unreadable worker records must not hide the rest of Activity.
  const recordedWorkers = await host.recordedWorkers(creators).catch((error: unknown) => {
    console.error('[bots] failed to read workers for Activity:', error)
    return []
  })

  const activity = buildBotActivity({
    bot,
    sessions,
    links,
    workers,
    handedAgents,
    recordedWorkers,
    automations,
    runs,
    automationChats,
    sessionStatus: (sessionId) => activityStatus(rowByPaneKey.get(chatPaneKey(sessionId))),
    now: readAt
  })
  const upNext = host.upNext?.(bot)
  return { ...activity, readAt, ...(upNext ? { upNext } : {}) }
}

export function runtimeBotActivityHost(runtime: OrcaRuntimeService): BotActivityHost {
  return {
    bots: () => runtime.parts.bots.records.list(),
    externalConversations: (folderWorkspaceId) =>
      runtime.listFolderWorkspaces().find((folder) => folder.id === folderWorkspaceId)
        ?.externalConversations ?? [],
    chatTabs: async (workspaceId, groupId) =>
      runtime.parts.chats.listChatSessionTabs(workspaceId, groupId),
    statusRows: () => runtime.parts.host.getAgentStatusSnapshotFn?.() ?? [],
    orchestrationByPaneKey: () => runtime.parts.bots.agentOrchestrationByPaneKey(),
    pairedHandedAgents: (bot) => readPairedHandedAgents(runtime, bot),
    agentNamer: () => {
      const name = runtime.parts.mail.orchestrationSenderNames.agentRowNamer()
      return (row) =>
        name({
          paneKey: row.paneKey,
          tabId: row.tabId ?? parsePaneKey(row.paneKey)?.tabId,
          worktreeId: row.worktreeId,
          agentType: row.agentType ?? null,
          providerSessionId: row.providerSession?.id
        })
    },
    handedWorktreeIds: async (bot) => {
      const home = folderWorkspaceKey(bot.folderWorkspaceId)
      return (
        worktreesUnderHomes(await runtime.parts.projects.listWorkspaceLineage(), [home]).get(
          home
        ) ?? new Set()
      )
    },
    workspaceOriginChats: (bot, ids) => readLocalWorkspaceOriginChats(runtime, bot, ids),
    workspaceExists: (id) => runtime.parts.host.requireStore().getWorktreeMeta(id) !== undefined,
    // Before the record store opens, the index would keep a base with no chats.
    automationChats: (inputs) =>
      recordedAutomationChatNames(
        readAgentSessionRecordStore() ? runtime.parts.bots.botChatTreeIndex : null,
        inputs
      ),
    upNext: (bot) => {
      const now = Date.now()
      const state = runtime.parts.bots.lookAround.get(bot.id)
      const selected = selectedSavedAccount(bot.agent)
      const nextAt = lookAroundNextAt(bot, state, now, selected)
      const dueNow = !bot.paused && lookAroundDueAt(bot, state, now, false, selected) !== null
      return lookAroundUpNext(runtime.parts.bots.lookAround, bot, now, nextAt, dueNow)
    },
    automations: () => runtime.parts.commands.automations.listForScope().automations,
    automationRuns: (automationIds) =>
      runtime.parts.commands.automations.listRunsByAutomation(automationIds),
    recordedWorkers: async (creators) => {
      const created = await orchestrationReader().read(
        runtime.parts.orchestration.getOrchestrationDb(),
        'dispatchesCreatedByAny',
        { creators, recentLimit: BOT_ACTIVITY_COMPLETED_LIMIT }
      )
      const creatorById = new Map(created.map((dispatch) => [dispatch.id, dispatch]))
      const { readDispatchWorkers } =
        await import('../../runtime/rpc/methods/orchestration/worker/session-workers-method')
      const workers = await readDispatchWorkers(
        runtime,
        created.map((dispatch) => dispatch.id),
        { lostTerminalsEnded: true }
      )
      return workers.flatMap((worker) => {
        const dispatch = creatorById.get(worker.dispatchId)
        return dispatch
          ? [
              {
                worker,
                creatorSessionId: dispatch.creatorOrcaSessionId,
                creatorPaneKey: dispatch.creatorPaneKey
              }
            ]
          : []
      })
    }
  }
}

const sharedActivityBuilds = createSharedBotBuilds<BotActivityRead>()

/** Callers share builds, so more open clients do not multiply the work. */
export function readSharedBotActivity(
  runtime: OrcaRuntimeService,
  botId: string,
  host: BotActivityHost = runtimeBotActivityHost(runtime)
): Promise<BotActivityRead> {
  return sharedActivityBuilds(runtime, botId, () => readBotActivity(host, botId))
}
