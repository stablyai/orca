// Propagate updated bot launch settings to the bot's existing home-workspace chats.
import type { Bot } from '../../shared/bot-types'
import { isBotGroupMemberSession } from '../../shared/bots/bot-group'
import { botHomes } from '../../shared/bots/bot-home-of'
import { runKeyedSerializedOperation } from '../../shared/concurrency/keyed-serialized-operations'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { botHomeRootOf } from './bot-home-chat-name'
import { botEffectiveLaunchOptions } from './bot-start-options'
import { requireStructuredHost } from './bot-structured-host'

const launchSyncQueues = new Map<string, Promise<void>>()

function workerSessionRoots(
  runtime: OrcaRuntimeService,
  candidateRoots: readonly string[]
): Set<string> {
  if (candidateRoots.length === 0) {
    return new Set()
  }
  const rows = runtime
    .getOrchestrationDb()
    .db.prepare(
      `SELECT DISTINCT assignee_orca_session_id FROM dispatch_contexts
       WHERE assignee_orca_session_id IN (SELECT value FROM json_each(?))`
    )
    .all(JSON.stringify(candidateRoots))
  const found = new Set<string>()
  for (const row of rows) {
    if (
      row &&
      typeof row === 'object' &&
      'assignee_orca_session_id' in row &&
      typeof row.assignee_orca_session_id === 'string'
    ) {
      found.add(row.assignee_orca_session_id)
    }
  }
  return found
}

function ownSetupAutomationSessionRoots(
  runtime: OrcaRuntimeService,
  botId: string,
  rootOf: (sessionId: string) => string
): Set<string> {
  const automations = runtime
    .listAutomationsForScope()
    .automations.filter(
      (entry) =>
        entry.bot?.botId === botId &&
        entry.bot.runsIn === 'new' &&
        entry.bot.agentSetup !== undefined
    )
  if (automations.length === 0) {
    return new Set()
  }
  const runsByAutomation = runtime.listAutomationRunsByAutomation(
    automations.map((entry) => entry.id)
  )
  const roots = new Set<string>()
  for (const runs of runsByAutomation.values()) {
    for (const run of runs) {
      if (run.chatSessionId) {
        roots.add(rootOf(run.chatSessionId))
      }
    }
  }
  return roots
}

/** Applies the bot's latest launch options to matching-provider non-worker chats in its home workspace. */
export function syncBotLaunchOptions(
  runtime: OrcaRuntimeService,
  botId: string,
  expectedAgent: Bot['agent'],
  previousSetup?: Pick<Bot, 'agent' | 'launch'>
): Promise<void> {
  return runKeyedSerializedOperation(launchSyncQueues, botId, async () => {
    try {
      const host = await requireStructuredHost(runtime).catch(() => null)
      if (!host) {
        return
      }
      const bot = runtime.bots.list().find((entry) => entry.id === botId)
      if (!bot || bot.agent !== expectedAgent) {
        return
      }
      const settings = runtime.requireStore().getSettings()
      const options = botEffectiveLaunchOptions(settings, bot)
      const previousOptions =
        previousSetup && previousSetup.agent === bot.agent
          ? botEffectiveLaunchOptions(settings, previousSetup)
          : undefined
      const homeWorkspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
      const rootOf = botHomeRootOf(host)
      const homeRoots = new Set(botHomes(bot).map((entry) => rootOf(entry.sessionId)))
      const candidates = host.deps.store
        .listRecords()
        .filter(
          (record) =>
            record.location.workspaceId === homeWorkspaceId &&
            record.provider === bot.agent &&
            !isBotGroupMemberSession(record.sessionId) &&
            !isBotGroupMemberSession(rootOf(record.sessionId)) &&
            !host.deps.store.deletedChats.hasSession(record.sessionId) &&
            !host.deps.store.isSessionUnreadable(record.sessionId)
        )
      const nonHomeRoots = [
        ...new Set(
          candidates
            .map((record) => rootOf(record.sessionId))
            .filter((root) => !homeRoots.has(root))
        )
      ]
      const excluded = new Set([
        ...workerSessionRoots(runtime, nonHomeRoots),
        ...ownSetupAutomationSessionRoots(runtime, bot.id, rootOf)
      ])
      const targets = candidates.filter((record) => {
        const root = rootOf(record.sessionId)
        return homeRoots.has(root) || !excluded.has(root)
      })
      for (let i = 0; i < targets.length; i += 8) {
        await Promise.all(
          targets.slice(i, i + 8).map((record) =>
            host.mutations
              .applyLaunchOptions(record.sessionId, {
                provider: bot.agent,
                options,
                ...(previousOptions ? { previousOptions } : {})
              })
              .catch((error: unknown) => {
                console.warn(
                  "[bots] could not apply updated launch options to a bot's existing chat",
                  record.sessionId,
                  error
                )
              })
          )
        )
      }
    } catch (error: unknown) {
      console.warn("[bots] could not propagate updated launch options to bot's chats", botId, error)
    }
  })
}
