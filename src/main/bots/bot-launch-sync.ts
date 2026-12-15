// Propagate updated bot launch settings to the bot's existing home-workspace chats.
import type { Bot } from '../../shared/bot-types'
import { botGroupRoomMembers, isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomes } from '../../shared/bots/bot-home-of'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { workspaceConversationKeys } from '../runtime/agent-session/records/agent-session-conversation-key-index'
import { runtimeBotGroups } from './bot-group-runtime'
import { botHomeRootOf } from './bot-home-chat-name'
import { botEffectiveLaunchOptions } from './bot-start-options'
import { requireStructuredHost } from './bot-structured-host'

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
  return excluded
}

export function syncBotLaunchOptions(
  runtime: OrcaRuntimeService,
  botId: string,
  expectedAgent: Bot['agent'],
  previousSetup?: Pick<Bot, 'agent' | 'launch'>
): Promise<void> {
  return runKeyedSerializedOperation(launchSyncQueues, botId, async () => {
    try {
      const host = await requireStructuredHost(runtime).catch(() => null)
      const bot = host ? runtime.bots.list().find((entry) => entry.id === botId) : null
      if (!host || !bot || bot.agent !== expectedAgent) {
        return
      }
      const settings = runtime.requireStore().getSettings()
      const options = botEffectiveLaunchOptions(settings, bot)
      const previousOptions =
        previousSetup?.agent === bot.agent
          ? botEffectiveLaunchOptions(settings, previousSetup)
          : undefined
      const rootOf = botHomeRootOf(host)
      const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
      const { store } = host.deps
      const candidates: { sessionId: string; root: string }[] = []
      const nonHomeRootSet = new Set<string>()
      const groupSessions = new Set<string>()
      const homeWs = folderWorkspaceKey(bot.folderWorkspaceId)
      for (const sessionId of store.conversationIdsKeyedBy(workspaceConversationKeys, homeWs)) {
        if (store.deletedChats.hasSession(sessionId) || store.isSessionUnreadable(sessionId)) {
          continue
        }
        const record = store.getRecord(sessionId)
        if (record?.provider !== bot.agent) {
          continue
        }
        if (isBotGroupMemberSession(sessionId)) {
          groupSessions.add(sessionId)
          continue
        }
        const root = rootOf(sessionId)
        if (!root || isBotGroupMemberSession(root)) {
          continue
        }
        candidates.push({ sessionId, root })
        if (!homeRoots.has(root)) {
          nonHomeRootSet.add(root)
        }
      }
      const excluded =
        nonHomeRootSet.size > 0
          ? excludedNonHomeRoots(runtime, bot.id, [...nonHomeRootSet], rootOf)
          : null
      const targetIds = candidates
        .filter((c) => homeRoots.has(c.root) || !excluded?.has(c.root))
        .map((c) => c.sessionId)
      // Departed members keep their sessions for history only.
      if (groupSessions.size > 0) {
        for (const group of runtimeBotGroups(runtime).store.list()) {
          for (const member of botGroupRoomMembers(group).flat()) {
            if (member.botId === bot.id && groupSessions.has(member.sessionId)) {
              targetIds.push(member.sessionId)
            }
          }
        }
      }
      await host.mutations.applyLaunchOptionsBatch(targetIds, {
        provider: bot.agent,
        options,
        ...(previousOptions ? { previousOptions } : {})
      })
    } catch (error: unknown) {
      console.warn("[bots] could not propagate updated launch options to bot's chats", botId, error)
    }
  })
}
