import type { Bot } from '#shared/bot-types'
import type {
  BotUsageProviderReport,
  BotUsageQueryInput,
  BotUsageReport
} from '#shared/agent-usage/analytics/bot-usage'
import { BotUsageQuery } from '#shared/agent-usage/analytics/bot-usage'
import { isNativeLocalLocation } from '#shared/execution-host/execution-host'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { conversationRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import { invokeHostUsageAnalytics } from '../usage/host-usage-analytics'
import { getPublishedHostDescriptor } from '../runtime/hosts/platform-probe/host-descriptor'
import { addBotUsageCounts } from '../usage/reporting/bot-usage-query'
import { isBotBackgroundRun } from './automations/bot-background-run-records'
import type { AgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store'
import type { BotChatBaseBuild } from './chat-tree/bot-chat-tree-base'
import { readBotChatBase } from './chat-tree/bot-chat-tree-host'
import { runtimeBotActivityHost } from './work/bot-activity-host'
import { orchestrationReader } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  nativeUsageAliases,
  botUsageOwnership,
  excludeUsageDescendants,
  usageAliasKey,
  usageOriginProven
} from './bot-usage-ownership'

type UsageSubject = {
  sessionId: string
  chatId: string | null
  kind: 'chat' | 'worker' | 'background'
}

/** The sessions whose usage may be the bot's: its chats, their workers and its background runs. */
function collectUsageSubjects(
  runtime: OrcaRuntimeService,
  bot: Bot,
  store: AgentSessionRecordStore,
  build: BotChatBaseBuild
) {
  const scope = {
    executionHostId: 'local' as const,
    wslDistro: null,
    workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
    workspaceKind: 'folder' as const
  }
  const home = store.listWorkspaceSessions(scope)
  const dispatches = build.placement.dispatches()
  let workersWithoutSession = 0
  let remoteDispatches = 0
  const subjects: UsageSubject[] = []
  const walkedWorkers = new Set<string>()
  const workerRoots = new Set<string>()
  for (const dispatch of dispatches) {
    if (dispatch.serverEnvironmentId) {
      remoteDispatches++
      continue
    }
    if (!dispatch.workerSessionId) {
      workersWithoutSession++
      continue
    }
    const root = build.rootOf(dispatch.workerSessionId)
    workerRoots.add(root)
    const walkKey = JSON.stringify([root, dispatch.chatId])
    if (walkedWorkers.has(walkKey)) {
      continue
    }
    walkedWorkers.add(walkKey)
    const lineage = [dispatch.workerSessionId]
    const visited = new Set<string>()
    for (let index = 0; index < lineage.length; index++) {
      const sessionId = lineage[index]
      if (visited.has(sessionId)) {
        continue
      }
      visited.add(sessionId)
      const record = store.getConversation(sessionId)
      if (
        record?.conversationCommand?.command === 'clear' &&
        record.conversationCommand.phase === 'committed' &&
        record.conversationCommand.replacementSessionId
      ) {
        lineage.push(record.conversationCommand.replacementSessionId)
      }
      lineage.push(...(store.listClearedFrom(sessionId) ?? []))
      subjects.push({ sessionId, chatId: dispatch.chatId, kind: 'worker' })
    }
    if (!store.getConversation(root)) {
      workersWithoutSession++
    }
  }
  for (const sessionId of home?.sessionIds ?? []) {
    if (workerRoots.has(build.rootOf(sessionId))) {
      continue
    }
    const record = store.getConversation(sessionId)
    subjects.push({
      sessionId,
      chatId: build.rootOf(sessionId),
      kind:
        record && isBotBackgroundRun(runtime.parts.bots.lookAround, record) ? 'background' : 'chat'
    })
  }
  return {
    subjects,
    dispatches,
    workersWithoutSession,
    remoteDispatches,
    unreadable: home.hasUnreadable === true
  }
}

export async function readBotUsage(
  runtime: OrcaRuntimeService,
  bot: Bot,
  from: string,
  to: string
): Promise<BotUsageReport> {
  const store = await runtime.parts.host.openAgentSessionRecordStore()
  const db = runtime.parts.orchestration.getOrchestrationDb()
  const { build } = await readBotChatBase(
    {
      ...runtimeBotActivityHost(runtime),
      db: () => db,
      backgroundRuns: runtime.parts.bots.lookAround,
      ...(runtime.parts.bots.botChatTreeIndex
        ? { index: runtime.parts.bots.botChatTreeIndex }
        : {}),
      sessionRecords: async () => conversationRecordReader(store)
    },
    bot
  )
  const claims: Record<'claude' | 'codex', BotUsageQueryInput['claims']> = {
    claude: [],
    codex: []
  }
  const excluded = { claude: new Set<string>(), codex: new Set<string>() }
  const unsupportedProviders = new Set<string>()
  if (bot.agent !== 'claude' && bot.agent !== 'codex') {
    unsupportedProviders.add(bot.agent)
  }
  const unprovenOrigins = new Set<string>()
  const seenClaims = new Set<string>()
  const { subjects, dispatches, workersWithoutSession, remoteDispatches, unreadable } =
    collectUsageSubjects(runtime, bot, store, build)
  const dispatchIds = dispatches.map((dispatch) => dispatch.id)
  const ownership = botUsageOwnership(
    await orchestrationReader().read(db, 'botUsageOwnershipRows', {
      sessionIds: [...new Set(subjects.map((subject) => subject.sessionId))],
      dispatchIds
    }),
    dispatchIds,
    build.rootOf
  )
  let recordsUnavailable = unreadable
  for (const subject of subjects) {
    const record = store.getConversation(subject.sessionId)
    if (!record || !isNativeLocalLocation(record.location)) {
      recordsUnavailable = true
      continue
    }
    if (record.providerHandleChain.length === 0 && !record.neverStarted) {
      recordsUnavailable = true
    }
    for (const { handle } of record.providerHandleChain) {
      if (handle.agent !== 'claude' && handle.agent !== 'codex') {
        unsupportedProviders.add(handle.agent)
        continue
      }
      if (
        (handle.agent === 'claude' && handle.transport !== 'claude-sdk') ||
        (handle.agent === 'codex' && handle.transport !== 'codex-app-server')
      ) {
        unsupportedProviders.add(`${handle.agent}/${handle.transport}`)
        continue
      }
      const provider = handle.agent === 'claude' ? 'claude' : 'codex'
      const entityId = build.rootOf(subject.sessionId)
      const claimKey = JSON.stringify([
        handle.agent,
        handle.nativeId,
        entityId,
        subject.chatId,
        subject.kind
      ])
      if (seenClaims.has(claimKey)) {
        continue
      }
      seenClaims.add(claimKey)
      const owners = store.conversationIdsKeyedBy(
        nativeUsageAliases,
        usageAliasKey(handle.agent, handle.nativeId)
      )
      const workerStart = ownership.startedAt.get(entityId)
      if (
        !usageOriginProven(
          record,
          handle.agent,
          handle.nativeId,
          subject.kind === 'worker' ? workerStart : 0
        ) ||
        (subject.kind === 'worker' && workerStart === undefined)
      ) {
        unprovenOrigins.add(usageAliasKey(handle.agent, handle.nativeId))
        excluded[provider].add(handle.nativeId)
        if (subject.kind === 'worker') {
          ownership.excluded.add(entityId)
        }
      }
      if (ownership.excluded.has(entityId) || owners.some((id) => build.rootOf(id) !== entityId)) {
        excluded[provider].add(handle.nativeId)
        if (subject.kind === 'worker') {
          ownership.excluded.add(entityId)
        }
      }
      claims[provider].push({
        sessionId: handle.nativeId,
        entityId,
        chatId: subject.chatId,
        kind: subject.kind
      })
    }
    if (record.provider !== 'claude' && record.provider !== 'codex') {
      unsupportedProviders.add(record.provider)
    }
  }
  excludeUsageDescendants(ownership.excluded, ownership.children)
  for (const provider of ['claude', 'codex'] as const) {
    for (const claim of claims[provider]) {
      if (ownership.excluded.has(claim.entityId)) {
        excluded[provider].add(claim.sessionId)
      }
    }
  }
  const providers = await Promise.all(
    (['claude', 'codex'] as const).map(async (provider) => {
      const params = BotUsageQuery.parse({
        from,
        to,
        claims: claims[provider],
        excludedSessionIds: [...excluded[provider]]
      })
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: The provider query returns the shared BotUsageProviderReport contract.
      return (await invokeHostUsageAnalytics({
        method: `${provider}Usage:getBotUsage`,
        params
      })) as BotUsageProviderReport
    })
  )
  return {
    schemaVersion: 1,
    botId: bot.id,
    bot: bot.name,
    from,
    to,
    hostScope: 'selected-host-native',
    hostInstallationId:
      getPublishedHostDescriptor(runtime.parts.host.getRuntimeId())?.installationId ?? null,
    timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    dayBasis: 'persisted-host-calendar-day',
    aggregationTimezone: null,
    costSource: 'api_equivalent_estimate',
    actualBilledCostUsd: null,
    subscriptionQuota: null,
    measuredTotal: providers.reduce<BotUsageReport['measuredTotal']>(
      (total, provider) => (provider.total ? addBotUsageCounts(total, provider.total) : total),
      null
    ),
    coverage: {
      complete: false,
      temporalOwnershipVerified: false,
      unsupportedProviders: [...unsupportedProviders],
      remoteDispatches,
      workersWithoutSession,
      recordsUnavailable,
      unprovenSessionOrigins: unprovenOrigins.size,
      nonexclusiveSessionRoots: ownership.excluded.size,
      workerDepthLimit: 8
    },
    providers
  }
}
