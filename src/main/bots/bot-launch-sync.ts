// Propagate updated bot launch settings to the bot's existing home-workspace chats.
import type { Bot } from '../../shared/bot-types'
import {
  isExternalStagedTarget,
  type AgentSessionChangeOrigin
} from '../../shared/agent-session/lifecycle/provider-switch/agent-session-provider-switch'
import { botGroupRoomMembers, isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomes } from '../../shared/bots/bot-home-of'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { LaunchOptionsStageTarget } from '../runtime/agent-session/records/agent-session-record-options'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { workspaceConversationKeys } from '../runtime/agent-session/records/agent-session-conversation-key-index'
import { botHomeRootOf } from './bot-home-chat-name'
import { botDefaultTarget, followsGroupDefault } from './bot-provider-switch-sync'
import { botEffectiveLaunchOptions, botLaunchOptionsMatch } from './bot-start-options'
import { requireStructuredHost } from './bot-structured-host'

const launchSyncQueues = new Map<string, Promise<void>>()

function currentGroupSessions(runtime: OrcaRuntimeService, botId: string): Set<string> {
  const db = runtime.getOrchestrationDb()
  const groups = db.botGroupStorageState() === 'populated' ? db.listBotGroups() : []
  return new Set(
    groups
      .flatMap(botGroupRoomMembers)
      .flat()
      .filter((member) => member.botId === botId)
      .map((member) => member.sessionId)
  )
}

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
  return excluded
}

export function syncBotLaunchOptions(
  runtime: OrcaRuntimeService,
  botId: string,
  committed: Pick<Bot, 'agent' | 'launch'>,
  previousSetup?: Pick<Bot, 'agent' | 'launch'>,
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
      const prior = previousSetup && botEffectiveLaunchOptions(settings, previousSetup)
      const previousOptions = previousSetup?.agent === bot.agent ? prior : undefined
      const groupBaselines = new Map<string, Record<string, string>>()
      const rootOf = botHomeRootOf(host)
      const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
      const ownerHomeRoot = bot.chatSessionId ? rootOf(bot.chatSessionId) : null
      const { store } = host.deps
      const skip = (id: string) =>
        store.deletedChats.hasSession(id) || store.isSessionUnreadable(id)
      let groupSessions: Set<string> | undefined
      const candidates: { sessionId: string; root: string }[] = []
      const nonHomeRootSet = new Set<string>()
      const followIds = new Set<string>(bot.chatSessionId ? [bot.chatSessionId] : [])
      const homeWs = folderWorkspaceKey(bot.folderWorkspaceId)
      for (const sessionId of store.conversationIdsKeyedBy(workspaceConversationKeys, homeWs)) {
        if (skip(sessionId)) {
          continue
        }
        const record = store.getRecord(sessionId)
        const root = record ? rootOf(sessionId) : null
        if (!record || !root) {
          continue
        }
        if (isBotGroupMemberSession(sessionId) || isBotGroupMemberSession(root)) {
          groupSessions ??= currentGroupSessions(runtime, botId)
          if (!groupSessions.has(sessionId) || !followsGroupDefault(record)) {
            continue
          }
          followIds.add(sessionId)
          const baseline =
            record.provider === previousSetup?.agent
              ? prior
              : record.stagedTargetSelection?.groupSourceOptions
          if (baseline) {
            groupBaselines.set(sessionId, baseline)
            if (record.provider === bot.agent) {
              candidates.push({ sessionId, root })
            }
          }
          continue
        }
        if (ownerHomeRoot !== null && root === ownerHomeRoot) {
          followIds.add(sessionId)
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
      const stageTargets = [...followIds].flatMap<LaunchOptionsStageTarget>((sessionId) => {
        const rec = skip(sessionId) ? null : store.getRecord(sessionId)
        if (!rec) {
          return []
        }
        if (rec.provider !== bot.agent) {
          return [
            {
              sessionId,
              targetSelection: defaultTarget,
              groupSourceOptions: groupBaselines.get(sessionId)
            }
          ]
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
        acceptsRecord: (record) => {
          const baseline = groupBaselines.get(record.sessionId)
          return (
            !baseline ||
            (followsGroupDefault(record) &&
              botLaunchOptionsMatch(record.provider, record.options, baseline))
          )
        },
        ...(previousOptions ? { previousOptions } : {}),
        ...(changedBy ? { changedBy } : {}),
        ...(stageTargets.length > 0 ? { stageTargets } : {})
      })
    } catch (error: unknown) {
      console.warn("[bots] could not propagate updated launch options to bot's chats", botId, error)
    }
  })
}
