// Propagate updated bot launch settings to the bot's existing home-workspace chats and group seats.
import type { Bot } from '../../shared/bot-types'
import {
  isExternalStagedTarget,
  type AgentSessionChangeOrigin
} from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomes } from '../../shared/bots/bot-home-of'
import { botLaunchSeedOptions } from '../../shared/bots/bot-launch'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { supportedStructuredSeedOptions } from '../runtime/agent-session/installation/structured-agent-runtime-metadata'
import type { LaunchOptionsStageTarget } from '../runtime/agent-session/records/agent-session-record-options'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { workspaceConversationKeys } from '../runtime/agent-session/records/agent-session-conversation-key-index'
import { readBotGroupPermissionSessions } from './bot-group-permission-sessions'
import { botHomeRootOf } from './bot-home-chat-name'
import { botDefaultTarget } from './bot-provider-switch-sync'
import { botEffectiveLaunchOptions } from './bot-start-options'
import { requireStructuredHost } from './bot-structured-host'

const SEAT_BATCH = 200
const launchSyncQueues = new Map<string, Promise<void>>()

function excludedNonHomeRoots(
  runtime: OrcaRuntimeService,
  botId: string,
  nonHomeRoots: readonly string[],
  rootOf: (sessionId: string) => string
): Set<string> {
  const rows = runtime
    .getOrchestrationDb()
    .db.prepare(
      'SELECT DISTINCT assignee_orca_session_id FROM dispatch_contexts WHERE assignee_orca_session_id IN (SELECT value FROM json_each(?))'
    )
    .all(JSON.stringify(nonHomeRoots))
  const excluded = new Set(
    rows
      .map((r) => (r && typeof r === 'object' ? Object.values(r)[0] : null))
      .filter((id): id is string => typeof id === 'string')
  )
  const ownIds = runtime
    .listAutomationsForScope()
    .automations.filter((a) => a.bot?.botId === botId && a.bot.runsIn === 'new' && a.bot.agentSetup)
    .map((a) => a.id)
  for (const runs of ownIds.length ? runtime.listAutomationRunsByAutomation(ownIds).values() : []) {
    for (const run of runs) {
      if (run.chatSessionId) {
        excluded.add(rootOf(run.chatSessionId))
      }
    }
  }
  const own = new Set(ownIds)
  const recorded = own.size
    ? runtime.getOrchestrationDb().listBotConversationActsFor(nonHomeRoots)
    : []
  for (const [root, { automationId }] of recorded) {
    if (automationId && own.has(automationId)) {
      excluded.add(root)
    }
  }
  return excluded
}

type BotSetup = Pick<Bot, 'agent' | 'launch'>

/** Room and thread seats still on the bot's previous launch take the keys this save changed; a seat
 *  on another value was picked in its room and keeps it. */
async function syncGroupSeats(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  botId: string,
  committed: BotSetup,
  previous: BotSetup | undefined,
  changedBy?: AgentSessionChangeOrigin
): Promise<void> {
  if (previous?.agent !== committed.agent) {
    return
  }
  const own = ({ agent, launch }: BotSetup) =>
    supportedStructuredSeedOptions(agent, botLaunchSeedOptions(launch))
  const [saved, next] = [own(previous), own(committed)]
  const changed = STRUCTURED_LAUNCH_SEED_OPTION_IDS.filter((key) => saved[key] !== next[key])
  const seatIds = changed.length
    ? (readBotGroupPermissionSessions(runtime).byBotId.get(botId) ?? [])
    : []
  const options = botEffectiveLaunchOptions(runtime.requireStore().getSettings(), committed)
  // Batched so a bot in very many threads never holds the main process for a frame.
  for (let i = 0; i < seatIds.length; i += SEAT_BATCH) {
    await host.mutations.applyLaunchOptionsBatch(seatIds.slice(i, i + SEAT_BATCH), {
      provider: committed.agent,
      options,
      seatEdits: [{ saved, changed, options }],
      ...(changedBy ? { changedBy } : {})
    })
  }
}

/** For a launch the bot took from a pick in its own chat: only its group seats still have to follow. */
export function syncBotGroupSeatLaunch(
  runtime: OrcaRuntimeService,
  botId: string,
  committed: BotSetup,
  previous: BotSetup,
  changedBy?: AgentSessionChangeOrigin
): Promise<void> {
  return runKeyedSerializedOperation(launchSyncQueues, botId, async () => {
    try {
      const host = getStructuredAgentSessionHost()
      if (host) {
        await syncGroupSeats(runtime, host, botId, committed, previous, changedBy)
      }
    } catch (error: unknown) {
      console.warn("[bots] could not propagate a picked launch to bot's group seats", botId, error)
    }
  })
}

export function syncBotLaunchOptions(
  runtime: OrcaRuntimeService,
  botId: string,
  committed: BotSetup,
  previousSetup?: BotSetup,
  changedBy?: AgentSessionChangeOrigin
): Promise<void> {
  return runKeyedSerializedOperation(launchSyncQueues, botId, async () => {
    try {
      const host = await requireStructuredHost(runtime).catch(() => null)
      const bot = host ? runtime.bots.list().find((entry) => entry.id === botId) : null
      if (!host || !bot || bot.agent !== committed.agent) {
        return
      }
      const settings = runtime.requireStore().getSettings()
      const options = botEffectiveLaunchOptions(settings, committed)
      const previousOptions =
        previousSetup?.agent === bot.agent
          ? botEffectiveLaunchOptions(settings, previousSetup)
          : undefined
      const rootOf = botHomeRootOf(host)
      const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
      const ownerHomeRoot = bot.chatSessionId ? rootOf(bot.chatSessionId) : null
      const { store } = host.deps
      const skip = (id: string) =>
        isBotGroupMemberSession(id) ||
        store.deletedChats.hasSession(id) ||
        store.isSessionUnreadable(id)
      const candidates: { sessionId: string; root: string }[] = []
      const nonHomeRootSet = new Set<string>()
      const ownerHomeIds = new Set<string>(bot.chatSessionId ? [bot.chatSessionId] : [])
      const homeWs = folderWorkspaceKey(bot.folderWorkspaceId)
      for (const sessionId of store.conversationIdsKeyedBy(workspaceConversationKeys, homeWs)) {
        if (skip(sessionId)) {
          continue
        }
        const record = store.getRecord(sessionId)
        const root = record ? rootOf(sessionId) : null
        if (!record || !root || isBotGroupMemberSession(root)) {
          continue
        }
        if (ownerHomeRoot !== null && root === ownerHomeRoot) {
          ownerHomeIds.add(sessionId)
        }
        if (record.provider !== bot.agent) {
          continue
        }
        candidates.push({ sessionId, root })
        if (!homeRoots.has(root)) {
          nonHomeRootSet.add(root)
        }
      }
      const defaultTarget = botDefaultTarget(committed, settings)
      const stageTargets = [...ownerHomeIds].flatMap<LaunchOptionsStageTarget>((sessionId) => {
        const rec = skip(sessionId) ? null : store.getRecord(sessionId)
        if (!rec) {
          return []
        }
        if (rec.provider !== bot.agent) {
          return [{ sessionId, targetSelection: defaultTarget }]
        }
        return isExternalStagedTarget(rec.stagedTargetSelection) ||
          rec.defaultSwitchDismissedAt !== undefined
          ? [{ sessionId, targetSelection: null }]
          : []
      })
      const excluded =
        nonHomeRootSet.size > 0
          ? excludedNonHomeRoots(runtime, bot.id, [...nonHomeRootSet], rootOf)
          : null
      const targetIds = candidates
        .filter((c) => homeRoots.has(c.root) || !excluded?.has(c.root))
        .map((c) => c.sessionId)
      await host.mutations.applyLaunchOptionsBatch(targetIds, {
        provider: bot.agent,
        options,
        ...(previousOptions ? { previousOptions } : {}),
        ...(changedBy ? { changedBy } : {}),
        ...(stageTargets.length > 0 ? { stageTargets } : {})
      })
      await syncGroupSeats(runtime, host, bot.id, committed, previousSetup, changedBy)
    } catch (error: unknown) {
      console.warn("[bots] could not propagate updated launch options to bot's chats", botId, error)
    }
  })
}
