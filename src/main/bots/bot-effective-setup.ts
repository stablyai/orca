import type { Bot } from '#shared/bot-types'
import { isBotGroupMemberSession } from '#shared/bots/groups/bot-group'
import { botHomes } from '#shared/bots/chats/bot-home-of'
import {
  botModelRelayBackupSetups,
  botModelRelayPrimarySetup,
  type RelaySlot,
  type RelaySlotSetup
} from '#shared/bots/bot-model-relay'
import { runKeyedSerializedOperation } from '#shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import {
  isExternalStagedTarget,
  type AgentSessionChangeOrigin,
  type StructuredAgentSessionStagedTargetSelection
} from '#shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { filterSupportedSwitchOptions } from '../native-chat/agent-session-wire/operations/structured-agent-session-provider-handoff'
import { refuseUnsupportedTargetPick } from '../native-chat/agent-session-wire/operations/structured-agent-session-target-selection'
import type { LaunchOptionsStageTarget } from '../runtime/agent-session/records/agent-session-record-options'
import { workspaceConversationKeys } from '../runtime/agent-session/records/agent-session-conversation-key-index'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { BotModelRelayController } from './bot-model-relay-controller'
import { botEffectiveLaunchOptions } from './chats/bot-start-options'
import { requireStructuredHost } from './hosts/bot-structured-host'
import { botHomeRootOf } from './workspaces/bot-home-chat-name'

const launchSyncQueues = new Map<string, Promise<void>>()

export function runBotLaunchSyncSerialized<T>(botId: string, work: () => Promise<T>): Promise<T> {
  return runKeyedSerializedOperation(launchSyncQueues, botId, work)
}

export type SyncBotRelayOptions = {
  /** Prior relay config when backups were edited or cleared so chats on removed agents return to Model 1. */
  previousRelay?: Bot['modelRelay'] | null
  /** Baseline composer override explicitly cleared by the owner via switchSlot; preserves newer picks. */
  clearedOverride?: {
    sessionId: string
    agent: string
    model?: string
    effort?: string
  }
}

/** Clears a composer-staged override target after an explicit switchSlot only if still unchanged. */
export async function clearOwnerOverrideStagedTarget(
  host: StructuredAgentSessionHost,
  targetIds: readonly string[],
  effectiveAgent: Bot['agent'],
  targetSelection: { agent: Bot['agent']; options?: Record<string, string> },
  changedBy: AgentSessionChangeOrigin,
  cleared: SyncBotRelayOptions['clearedOverride']
): Promise<void> {
  if (!cleared || !targetIds.includes(cleared.sessionId)) {
    return
  }
  const rec = host.deps.store.getRecord(cleared.sessionId)
  const staged = rec?.stagedTargetSelection
  if (
    !rec ||
    !staged ||
    staged.agent !== cleared.agent ||
    (staged.options?.model ?? undefined) !== cleared.model ||
    (staged.options?.effort ?? undefined) !== cleared.effort
  ) {
    return
  }
  const nextTarget: StructuredAgentSessionStagedTargetSelection | null =
    rec.provider === effectiveAgent || refuseUnsupportedTargetPick(host.deps, rec, effectiveAgent)
      ? null
      : { ...targetSelection, changedBy }
  await host.deps.store.updateRecord(cleared.sessionId, {
    kind: 'staged-target-selection',
    targetSelection: nextTarget,
    now: Date.now()
  })
  host.publishWorkChanged(cleared.sessionId)
}

type RelayHost = { modelRelay?: Pick<BotModelRelayController, 'effectiveSetup'> } | null | undefined

/** The setup a bot currently runs on, falling back to its primary when relay is absent or not attached. */
export function resolveBotRelaySetup(
  host: RelayHost,
  bot: Bot
): { setup: RelaySlotSetup; activeSlot: RelaySlot } {
  const resolved = host?.modelRelay?.effectiveSetup(bot)
  if (resolved) {
    return resolved
  }
  return { setup: botModelRelayPrimarySetup(bot), activeSlot: 1 }
}

/** The bot as a new chat, automation or connector run should see it (effective agent and launch). */
export function botWithEffectiveSetup(host: RelayHost, bot: Bot): Bot {
  const { setup } = resolveBotRelaySetup(host, bot)
  if (
    setup.agent === bot.agent &&
    setup.launch?.model === bot.launch?.model &&
    JSON.stringify(setup.launch?.options ?? {}) === JSON.stringify(bot.launch?.options ?? {})
  ) {
    return bot
  }
  const next: Bot = { ...bot, agent: setup.agent }
  if (setup.launch) {
    next.launch = setup.launch
  } else {
    delete next.launch
  }
  return next
}

async function excludedRelayNonHomeRoots(
  runtime: OrcaRuntimeService,
  botId: string,
  homeWs: string,
  nonHomeRoots: readonly string[],
  rootOf: (sessionId: string) => string
): Promise<Set<string>> {
  const excluded = new Set<string>()
  const raw = await orchestrationReader()
    .read(runtime.getOrchestrationDb(), 'botOrchestrationRows', { worktreeIds: [homeWs] })
    .catch(() => null)
  if (raw) {
    for (const meta of raw.dispatchMetaById.values()) {
      if (meta.assignee_orca_session_id) {
        excluded.add(rootOf(meta.assignee_orca_session_id))
      }
    }
  }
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

/** Moves the bot's existing chats to its active relay slot: chats on that slot's agent take its
 *  options now, and any other chat has it picked for its next message via bot-sync staging rules. */
export function syncBotRelaySetup(
  runtime: OrcaRuntimeService,
  botId: string,
  syncOptions?: SyncBotRelayOptions
): Promise<void> {
  return runBotLaunchSyncSerialized(botId, async () => {
    try {
      const host =
        getStructuredAgentSessionHost() ?? (await requireStructuredHost(runtime).catch(() => null))
      const bot = host ? runtime.bots.list().find((entry) => entry.id === botId) : null
      if (!host || !bot) {
        return
      }
      const effective = botWithEffectiveSetup(runtime, bot)
      const settings = runtime.requireStore().getSettings()
      const options = botEffectiveLaunchOptions(settings, effective)
      const rootOf = botHomeRootOf(host)
      const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
      const { store } = host.deps
      const slotAgents = new Set<string>([
        bot.agent,
        ...botModelRelayBackupSetups(bot.modelRelay, true).map((slot) => slot.agent),
        ...botModelRelayBackupSetups(syncOptions?.previousRelay, true).map((slot) => slot.agent)
      ])
      const candidates: { sessionId: string; root: string }[] = []
      const nonHomeRootSet = new Set<string>()
      const homeWs = folderWorkspaceKey(bot.folderWorkspaceId)
      for (const sessionId of store.conversationIdsKeyedBy(workspaceConversationKeys, homeWs)) {
        if (
          isBotGroupMemberSession(sessionId) ||
          store.deletedChats.hasSession(sessionId) ||
          store.isSessionUnreadable(sessionId)
        ) {
          continue
        }
        const record = store.getRecord(sessionId)
        const root = record ? rootOf(sessionId) : null
        if (
          !record ||
          !root ||
          isBotGroupMemberSession(root) ||
          (!slotAgents.has(record.provider) && !homeRoots.has(root)) ||
          (!homeRoots.has(root) && host.deps.hasOpenDispatch?.(record) === true)
        ) {
          continue
        }
        candidates.push({ sessionId, root })
        if (!homeRoots.has(root)) {
          nonHomeRootSet.add(root)
        }
      }
      const excluded =
        nonHomeRootSet.size > 0
          ? await excludedRelayNonHomeRoots(runtime, bot.id, homeWs, [...nonHomeRootSet], rootOf)
          : null
      const overrideSessionId = runtime.modelRelay?.readState?.(bot.id)?.override?.sessionId
      const overrideRoot = overrideSessionId ? rootOf(overrideSessionId) : null
      const targetIds = candidates
        .filter((c) => c.root !== overrideRoot && (homeRoots.has(c.root) || !excluded?.has(c.root)))
        .map((c) => c.sessionId)
      const picked = filterSupportedSwitchOptions(host.deps.agents, effective.agent, options)
      const targetSelection = { agent: effective.agent, ...(picked ? { options: picked } : {}) }
      const changedBy: AgentSessionChangeOrigin = { at: Date.now(), via: 'settings' }
      const stageTargets = targetIds.flatMap<LaunchOptionsStageTarget>((sessionId) => {
        const rec = store.getRecord(sessionId)
        if (!rec) {
          return []
        }
        if (rec.provider !== effective.agent) {
          return [{ sessionId, targetSelection }]
        }
        return isExternalStagedTarget(rec.stagedTargetSelection) ||
          rec.defaultSwitchDismissedAt !== undefined
          ? [{ sessionId, targetSelection: null }]
          : []
      })
      await host.mutations.applyLaunchOptionsBatch(targetIds, {
        provider: effective.agent,
        options,
        changedBy,
        ...(stageTargets.length > 0 ? { stageTargets } : {})
      })
      await clearOwnerOverrideStagedTarget(
        host,
        targetIds,
        effective.agent,
        targetSelection,
        changedBy,
        syncOptions?.clearedOverride
      )
    } catch (error: unknown) {
      console.warn("[bots] could not propagate model relay options to bot's chats", botId, error)
    }
  })
}
