// Propagate updated bot launch settings to the bot's existing home-workspace chats and group seats.
import type { Bot } from '#shared/bot-types'
import {
  isExternalStagedTarget,
  type AgentSessionChangeOrigin
} from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomeSwitchKey, sameBotAgentSetup } from '#shared/bots/settings/bot-agent-setup'
import { botHomes } from '#shared/bots/chats/bot-home-of'
import { botLaunchSeedOptions } from '#shared/bots/chats/bot-launch'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { STRUCTURED_LAUNCH_SEED_OPTION_IDS } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import type { LaunchOptionsStageTarget } from '../../runtime/agent-session/records/agent-session-record-options'
import type { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { workspaceConversationKeys } from '../../runtime/agent-session/records/agent-session-conversation-key-index'
import { structuredWorkerIdentities } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import { botHomeRootOf } from '../workspaces/bot-home-chat-name'
import { botDefaultTarget } from './bot-provider-switch-sync'
import { botEffectiveLaunchOptions } from './bot-start-options'
import { requireStructuredHost } from '../hosts/bot-structured-host'

const SEAT_BATCH = 200
type BotLaunchSyncStatus = 'synced' | 'host_unavailable' | 'superseded' | 'failed'
const launchSyncQueues = new Map<string, Promise<void>>()

type CommittedLaunch = Pick<Bot, 'agent' | 'launch' | 'launchRevision'>

function stillCurrent(
  runtime: OrcaRuntimeService,
  botId: string,
  committed: CommittedLaunch
): boolean {
  const current = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  return (
    !!current &&
    current.launchRevision === committed.launchRevision &&
    sameBotAgentSetup(current, committed)
  )
}

async function botLaunchTargets(
  runtime: OrcaRuntimeService,
  botId: string,
  nonHomeRoots: readonly string[],
  rootOf: (sessionId: string) => string
) {
  const ownIds = nonHomeRoots.length
    ? runtime.parts.commands.automations
        .listForScope()
        .automations.filter(
          (a) => a.bot?.botId === botId && a.bot.runsIn === 'new' && a.bot.agentSetup
        )
        .map((a) => a.id)
    : []
  const { excluded, seats } =
    await runtime.parts.orchestration.orchestrationDatabase.botLaunchTargets({
      botId,
      roots: nonHomeRoots,
      automationIds: ownIds
    })
  // A worker already has its own launch when its chat opens, before the dispatch records its session.
  for (const root of nonHomeRoots) {
    if (structuredWorkerIdentities.getBySessionId(root)) {
      excluded.add(root)
    }
  }
  for (const runs of ownIds.length
    ? runtime.parts.commands.automations.listRunsByAutomation(ownIds).values()
    : []) {
    for (const run of runs) {
      if (run.chatSessionId) {
        excluded.add(rootOf(run.chatSessionId))
      }
    }
  }
  return { excluded, seats }
}

/** Room and thread seats take each key the save edited over a value picked in the room; a model edit brings the whole launch. */
async function syncGroupSeats(
  runtime: OrcaRuntimeService,
  host: StructuredAgentSessionHost,
  committed: CommittedLaunch & Pick<Bot, 'id'>,
  previousSetup: Pick<Bot, 'agent' | 'launch'> | undefined,
  changedBy: AgentSessionChangeOrigin | undefined,
  seatIds: readonly string[],
  onFailure?: () => void
): Promise<void> {
  const botId = committed.id
  const next = botLaunchSeedOptions(committed.launch)
  const previous = botLaunchSeedOptions(previousSetup?.launch)
  // A seat of this agent missed the saves made while the bot was on another one.
  const editedKeys = STRUCTURED_LAUNCH_SEED_OPTION_IDS.filter(
    (key) => previousSetup?.agent !== committed.agent || previous?.[key] !== next?.[key]
  )
  if (editedKeys.length === 0) {
    return
  }
  const options = botEffectiveLaunchOptions(
    runtime.parts.host.requireStore().getSettings(),
    committed
  )
  // Batched so writing thousands of seats never holds the main process for a frame.
  for (let i = 0; i < seatIds.length; i += SEAT_BATCH) {
    if (!stillCurrent(runtime, botId, committed)) {
      return
    }
    await host.mutations.applyLaunchOptionsBatch(seatIds.slice(i, i + SEAT_BATCH), {
      provider: committed.agent,
      isCurrent: () => stillCurrent(runtime, botId, committed),
      onFailure,
      options,
      editedKeys,
      ...(changedBy ? { changedBy } : {})
    })
  }
  const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
  // A paused bot's queued post would fail for good if its queue looked now.
  if (
    !stillCurrent(runtime, botId, committed) ||
    previousSetup?.agent === committed.agent ||
    bot?.paused ||
    !runtime.parts.bots.records.enabled()
  ) {
    return
  }
  // A post held by the old agent's usage limit can start on the new one now.
  for (const id of seatIds) {
    if (host.hasSession(id) && host.deps.store.getRecord(id)?.provider !== committed.agent) {
      host.queued.refresh(id)
    }
  }
}

/** Only the bot's group seats: a Home pick saves the bot's launch but leaves its other chats alone. */
export function syncBotGroupSeats(
  runtime: OrcaRuntimeService,
  botId: string,
  committed: CommittedLaunch,
  previousSetup: Pick<Bot, 'agent' | 'launch'>,
  changedBy: AgentSessionChangeOrigin
): Promise<void> {
  return runKeyedSerializedOperation(launchSyncQueues, botId, async () => {
    try {
      const host = await requireStructuredHost(runtime).catch(() => null)
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      if (!host || !bot || !stillCurrent(runtime, botId, committed)) {
        return
      }
      const { seats } = await runtime.parts.orchestration.orchestrationDatabase.botLaunchTargets({
        botId,
        roots: [],
        automationIds: []
      })
      if (stillCurrent(runtime, botId, committed)) {
        await syncGroupSeats(
          runtime,
          host,
          { ...committed, id: botId },
          previousSetup,
          changedBy,
          seats
        )
      }
    } catch (error: unknown) {
      console.warn("[bots] could not propagate a Home pick to bot's group seats", botId, error)
    }
  })
}

export function syncBotLaunchOptions(
  runtime: OrcaRuntimeService,
  botId: string,
  committed: CommittedLaunch,
  previousSetup?: Pick<Bot, 'agent' | 'launch'>,
  changedBy?: AgentSessionChangeOrigin
): Promise<BotLaunchSyncStatus> {
  return runKeyedSerializedOperation(launchSyncQueues, botId, async () => {
    const isCurrent = () => stillCurrent(runtime, botId, committed)
    if (!isCurrent()) {
      return 'superseded'
    }
    try {
      const host = await requireStructuredHost(runtime).catch(() => null)
      if (!host) {
        return 'host_unavailable'
      }
      const bot = runtime.parts.bots.records.list().find((entry) => entry.id === botId)
      if (!bot || !isCurrent()) {
        return 'superseded'
      }
      const settings = runtime.parts.host.requireStore().getSettings()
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
        const expectedHomeKey = rec.confirmedHomeKey
        if (
          expectedHomeKey &&
          expectedHomeKey ===
            botHomeSwitchKey(bot, rec.stagedTargetSelection?.agent ?? rec.provider)
        ) {
          return []
        }
        if (rec.provider !== bot.agent) {
          return [{ sessionId, expectedHomeKey, targetSelection: defaultTarget }]
        }
        return expectedHomeKey ||
          isExternalStagedTarget(rec.stagedTargetSelection) ||
          rec.defaultSwitchDismissedAt !== undefined
          ? [{ sessionId, expectedHomeKey, targetSelection: null }]
          : []
      })
      const { excluded, seats } = await botLaunchTargets(
        runtime,
        bot.id,
        [...nonHomeRootSet],
        rootOf
      )
      if (!stillCurrent(runtime, botId, committed)) {
        return 'superseded'
      }
      const targetIds = candidates
        .filter((c) => homeRoots.has(c.root) || !excluded.has(c.root))
        .map((c) => c.sessionId)
      let failed = false
      const onFailure = () => {
        failed = true
      }
      await host.mutations.applyLaunchOptionsBatch(targetIds, {
        isCurrent,
        onFailure,
        provider: bot.agent,
        options,
        ...(previousOptions ? { previousOptions } : {}),
        ...(changedBy ? { changedBy } : {}),
        ...(stageTargets.length > 0 ? { stageTargets } : {})
      })
      await syncGroupSeats(
        runtime,
        host,
        { ...committed, id: botId },
        previousSetup,
        changedBy,
        seats,
        onFailure
      )
      return !isCurrent() ? 'superseded' : failed ? 'failed' : 'synced'
    } catch (error: unknown) {
      console.warn("[bots] could not propagate updated launch options to bot's chats", botId, error)
      return 'failed'
    }
  })
}
