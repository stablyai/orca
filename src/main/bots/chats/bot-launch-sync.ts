// Propagate updated bot launch settings to the bot's existing home-workspace chats and group seats.
import type { Bot } from '../../../shared/bot-types'
import {
  isExternalStagedTarget,
  type AgentSessionChangeOrigin
} from '../../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isBotGroupMemberSession } from '../../../shared/bots/groups/bot-group'
import { botHomes } from '../../../shared/bots/chats/bot-home-of'
import { botLaunchSeedOptions } from '../../../shared/bots/chats/bot-launch'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import type { LaunchOptionsStageTarget } from '../../runtime/agent-session/records/agent-session-record-options'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { workspaceConversationKeys } from '../../runtime/agent-session/records/agent-session-conversation-key-index'
import { readBotGroupPermissionSessions } from '../groups/bot-group-permission-sessions'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'
import { botDefaultTarget } from './bot-provider-switch-sync'
import { botEffectiveLaunchOptions } from './bot-start-options'
import { botWithEffectiveSetup, runBotLaunchSyncSerialized } from '../bot-effective-setup'
export type { SyncBotRelayOptions } from '../bot-effective-setup'
import { requireStructuredHost } from '../hosts/bot-structured-host'

const SEAT_BATCH = 200
export type BotLaunchSyncStatus = 'synced' | 'host_unavailable' | 'superseded' | 'failed'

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
    ? runtime.getOrchestrationDb().botConversationActsFor.listBotConversationActsFor(nonHomeRoots)
    : []
  for (const [root, { automationId }] of recorded) {
    if (automationId && own.has(automationId)) {
      excluded.add(root)
    }
  }
  return excluded
}

/** Room and thread seats take each key the save edited over a value picked in the room; a model edit brings the whole launch. */
async function syncGroupSeats(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  botId: string,
  committed: Pick<Bot, 'agent' | 'launch'>,
  previousSetup: Pick<Bot, 'agent' | 'launch'> | undefined,
  changedBy: AgentSessionChangeOrigin | undefined
): Promise<void> {
  const next = botLaunchSeedOptions(committed.launch)
  const previous = botLaunchSeedOptions(previousSetup?.launch)
  // A seat of this agent missed the saves made while the bot was on another one.
  const editedKeys = STRUCTURED_LAUNCH_SEED_OPTION_IDS.filter(
    (key) => previousSetup?.agent !== committed.agent || previous?.[key] !== next?.[key]
  )
  if (editedKeys.length === 0) {
    return
  }
  const seatIds = readBotGroupPermissionSessions(runtime).byBotId.get(botId) ?? []
  const options = botEffectiveLaunchOptions(runtime.requireStore().getSettings(), committed)
  // Batched so writing thousands of seats never holds the main process for a frame.
  for (let i = 0; i < seatIds.length; i += SEAT_BATCH) {
    await host.mutations.applyLaunchOptionsBatch(seatIds.slice(i, i + SEAT_BATCH), {
      provider: committed.agent,
      options,
      editedKeys,
      ...(changedBy ? { changedBy } : {})
    })
  }
}

export function syncBotLaunchOptions(
  runtime: OrcaRuntimeService,
  botId: string,
  committed: Pick<Bot, 'agent' | 'launch'>,
  previousSetup?: Pick<Bot, 'agent' | 'launch'>,
  changedBy?: AgentSessionChangeOrigin
): Promise<BotLaunchSyncStatus> {
  return runBotLaunchSyncSerialized(botId, async () => {
    try {
      const host =
        getStructuredAgentSessionHost() ?? (await requireStructuredHost(runtime).catch(() => null))
      if (!host) {
        return 'host_unavailable'
      }
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      if (!bot || bot.agent !== committed.agent) {
        return 'superseded'
      }
      const settings = runtime.requireStore().getSettings()
      const effective = botWithEffectiveSetup(runtime, bot)
      const effectiveSetup =
        effective.agent === bot.agent && effective.launch === bot.launch ? committed : effective
      const options = botEffectiveLaunchOptions(settings, effectiveSetup)
      const previousOptions =
        previousSetup?.agent === effectiveSetup.agent
          ? botEffectiveLaunchOptions(settings, previousSetup)
          : undefined
      const rootOf = botHomeRootOf(host)
      const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
      const ownerHomeRoot = bot.chatSessionId ? rootOf(bot.chatSessionId) : null
      const overrideSessionId = runtime.modelRelay?.readState?.(bot.id)?.override?.sessionId
      const overrideRoot = overrideSessionId ? rootOf(overrideSessionId) : null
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
        if (record.provider !== effectiveSetup.agent) {
          continue
        }
        candidates.push({ sessionId, root })
        if (!homeRoots.has(root)) {
          nonHomeRootSet.add(root)
        }
      }
      const defaultTarget = botDefaultTarget(effectiveSetup, settings)
      const stageTargets = [...ownerHomeIds].flatMap<LaunchOptionsStageTarget>((sessionId) => {
        const rec = skip(sessionId) ? null : store.getRecord(sessionId)
        if (!rec || (overrideRoot !== null && rootOf(sessionId) === overrideRoot)) {
          return []
        }
        if (rec.provider !== effectiveSetup.agent) {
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
        .filter((c) => c.root !== overrideRoot && (homeRoots.has(c.root) || !excluded?.has(c.root)))
        .map((c) => c.sessionId)
      await host.mutations.applyLaunchOptionsBatch(targetIds, {
        provider: effectiveSetup.agent,
        options,
        ...(previousOptions ? { previousOptions } : {}),
        ...(changedBy ? { changedBy } : {}),
        ...(stageTargets.length > 0 ? { stageTargets } : {})
      })
      await syncGroupSeats(runtime, host, bot.id, effectiveSetup, previousSetup, changedBy)
      return 'synced'
    } catch (error: unknown) {
      console.warn("[bots] could not propagate updated launch options to bot's chats", botId, error)
      return 'failed'
    }
  })
}
