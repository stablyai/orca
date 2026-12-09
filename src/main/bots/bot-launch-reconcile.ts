import type { BotLookupIndex } from '../../shared/bots/bot-lookup-index'
// Latest-revision-wins, recoverable propagation and lazy reconciliation of bot launch options.
import type { Bot } from '../../shared/bot-types'
import {
  agentSessionExecutionLocationsEqual,
  type AgentSessionRecord
} from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionBotLaunchOptionsMerge } from '../runtime/agent-session/records/agent-session-record-options'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import {
  botChatLaunchDefaults,
  supportedBotLaunchKeys,
  type BotLaunchSettings
} from './bot-start-options'
import {
  BotLaunchStaleWriteError,
  botHomeExecutionLocation,
  cleanupSupersededRevision,
  createBotLaunchReconciler,
  isBotLaunchSupersededError,
  isLeaseMovedError,
  isRecordWritableForOptions,
  sharedBotLaunchReconciler,
  type BotLaunchReconciler
} from './bot-launch-reconciler-state'

export {
  botHomeExecutionLocation,
  createBotLaunchReconciler,
  sharedBotLaunchReconciler,
  type BotLaunchReconciler
}

const MAX_FENCE_RETRIES = 3

export type BotLaunchReconcileStore = {
  getRecord: (sessionId: string) => AgentSessionRecord | null
  mergeBotLaunchOptions: (
    args: AgentSessionBotLaunchOptionsMerge,
    check?: (record: AgentSessionRecord) => void
  ) => Promise<AgentSessionRecord>
}

export type ReconcileSessionResult = 'aligned' | 'skipped' | 'superseded' | 'pending'
type TargetBot = Pick<
  Bot,
  'id' | 'agent' | 'folderWorkspaceId' | 'hostId' | 'launch' | 'launchRevision'
>

export async function reconcileBotSessionLaunchOptions(
  deps: {
    store: BotLaunchReconcileStore
    getBot: (botId: string) => Bot | undefined
    settings: () => BotLaunchSettings
    reconciler?: BotLaunchReconciler
    now?: () => number
  },
  targetBot: TargetBot,
  sessionId: string
): Promise<ReconcileSessionResult> {
  const reconciler = deps.reconciler ?? sharedBotLaunchReconciler
  const targetRevision = targetBot.launchRevision ?? 0
  const expectedLocation = botHomeExecutionLocation(targetBot)
  const checkStillCurrent = (): Bot | null => {
    const live = deps.getBot(targetBot.id)
    if (
      !live ||
      live.agent !== targetBot.agent ||
      (live.launchRevision ?? 0) !== targetRevision ||
      live.folderWorkspaceId !== targetBot.folderWorkspaceId ||
      live.hostId !== targetBot.hostId
    ) {
      return null
    }
    return live
  }
  for (let attempt = 0; attempt < MAX_FENCE_RETRIES; attempt += 1) {
    const liveBot = checkStillCurrent()
    if (!liveBot) {
      cleanupSupersededRevision(reconciler, deps.getBot, targetBot.id, targetRevision)
      return 'superseded'
    }
    const record = deps.store.getRecord(sessionId)
    if (
      !record ||
      record.provider !== liveBot.agent ||
      !agentSessionExecutionLocationsEqual(record.location, expectedLocation)
    ) {
      reconciler.clearSession(targetBot.id, targetRevision, sessionId)
      return 'skipped'
    }
    if ((record.botLaunchRevision ?? 0) > targetRevision) {
      cleanupSupersededRevision(reconciler, deps.getBot, targetBot.id, targetRevision)
      return 'superseded'
    }
    // This exact revision was already applied durably: preserve manual per-chat overrides.
    if ((record.botLaunchRevision ?? 0) === targetRevision) {
      reconciler.clearSession(targetBot.id, targetRevision, sessionId)
      return 'aligned'
    }
    if (!isRecordWritableForOptions(record)) {
      reconciler.markPendingSession(targetBot.id, targetRevision, sessionId)
      return 'pending'
    }
    const expectedFence = record.lease.runtimeFence
    const now = deps.now?.() ?? Date.now()
    // Pre-SQL queue-head guard only; durable revision monotonicity & same-revision idempotency
    // are enforced atomically inside SQLite by mergeAgentSessionBotLaunchOptions.
    const checkTx = (txRecord: AgentSessionRecord) => {
      const txBot = checkStillCurrent()
      if (!txBot) {
        throw new BotLaunchStaleWriteError('bot_launch_revision_superseded')
      }
      if (
        txRecord.provider !== txBot.agent ||
        !agentSessionExecutionLocationsEqual(txRecord.location, expectedLocation)
      ) {
        throw new BotLaunchStaleWriteError('session_owner_or_workspace_changed')
      }
    }
    try {
      await deps.store.mergeBotLaunchOptions(
        {
          sessionId,
          fence: expectedFence,
          provider: liveBot.agent,
          location: expectedLocation,
          ownedKeys: supportedBotLaunchKeys(liveBot.agent),
          seed: botChatLaunchDefaults(deps.settings, liveBot),
          botLaunchRevision: targetRevision,
          now
        },
        checkTx
      )
      reconciler.clearSession(targetBot.id, targetRevision, sessionId)
      return 'aligned'
    } catch (error: unknown) {
      if (isBotLaunchSupersededError(error)) {
        cleanupSupersededRevision(reconciler, deps.getBot, targetBot.id, targetRevision)
        return 'superseded'
      }
      if (isLeaseMovedError(error) && attempt + 1 < MAX_FENCE_RETRIES) {
        continue
      }
      if (!checkStillCurrent()) {
        cleanupSupersededRevision(reconciler, deps.getBot, targetBot.id, targetRevision)
        return 'superseded'
      }
      reconciler.markPendingSession(targetBot.id, targetRevision, sessionId)
      console.warn('[bots] could not update session options after bot launch change; deferred', {
        botId: targetBot.id,
        launchRevision: targetRevision,
        sessionId,
        error
      })
      return 'pending'
    }
  }
  reconciler.markPendingSession(targetBot.id, targetRevision, sessionId)
  return 'pending'
}

export async function propagateBotLaunchOptionsToWorkspace(
  deps: {
    listWorkspaceStructuredSessions: (
      worktreeId: string
    ) => Promise<{ sessionIds: readonly string[] }>
    openAgentSessionRecordStore: () => Promise<BotLaunchReconcileStore>
    getBot: (botId: string) => Bot | undefined
    settings: () => BotLaunchSettings
    reconciler?: BotLaunchReconciler
    now?: () => number
  },
  bot: TargetBot
): Promise<{ pending: number; superseded: boolean }> {
  const reconciler = deps.reconciler ?? sharedBotLaunchReconciler
  const targetRevision = bot.launchRevision ?? 0
  const isCurrentRevision = (): boolean => {
    const live = deps.getBot(bot.id)
    return Boolean(
      live &&
      live.agent === bot.agent &&
      (live.launchRevision ?? 0) === targetRevision &&
      live.folderWorkspaceId === bot.folderWorkspaceId &&
      live.hostId === bot.hostId
    )
  }
  if (!isCurrentRevision()) {
    cleanupSupersededRevision(reconciler, deps.getBot, bot.id, targetRevision)
    return { pending: 0, superseded: true }
  }
  reconciler.markPendingWorkspace(bot.id, targetRevision)
  let sessionIds: readonly string[]
  let store: BotLaunchReconcileStore
  try {
    sessionIds = (
      await deps.listWorkspaceStructuredSessions(folderWorkspaceKey(bot.folderWorkspaceId))
    ).sessionIds
    if (!isCurrentRevision()) {
      cleanupSupersededRevision(reconciler, deps.getBot, bot.id, targetRevision)
      return { pending: 0, superseded: true }
    }
    store = await deps.openAgentSessionRecordStore()
    if (!isCurrentRevision()) {
      cleanupSupersededRevision(reconciler, deps.getBot, bot.id, targetRevision)
      return { pending: 0, superseded: true }
    }
  } catch (error: unknown) {
    if (!isCurrentRevision()) {
      cleanupSupersededRevision(reconciler, deps.getBot, bot.id, targetRevision)
      return { pending: 0, superseded: true }
    }
    reconciler.markPendingWorkspace(bot.id, targetRevision)
    console.warn('[bots] could not enumerate bot sessions after launch change; deferred', {
      botId: bot.id,
      launchRevision: targetRevision,
      error
    })
    return { pending: 1, superseded: false }
  }
  const remainingSessionIds = reconciler.markEnumerated(bot.id, targetRevision, sessionIds)
  let pendingCount = 0
  let superseded = false
  for (const sessionId of remainingSessionIds) {
    const outcome = await reconcileBotSessionLaunchOptions(
      { store, getBot: deps.getBot, settings: deps.settings, reconciler, now: deps.now },
      bot,
      sessionId
    )
    if (outcome === 'superseded') {
      superseded = true
      break
    }
    if (outcome === 'pending') {
      pendingCount += 1
    }
  }
  return { pending: pendingCount, superseded }
}

export type BotSessionLaunchReconcileDeps = {
  store: () => { getSettings?: () => BotLaunchSettings }
  recordStore?: () => BotLaunchReconcileStore | null
}

export function botSessionLaunchReconciliation(
  deps: BotSessionLaunchReconcileDeps,
  lookup: BotLookupIndex<Bot>
) {
  return async (sessionId: string) => {
    const store = deps.recordStore?.()
    const record = store?.getRecord(sessionId)
    const bot = record && lookup.byHome(record.location.workspaceId)
    if (
      store &&
      record &&
      bot &&
      record.provider === bot.agent &&
      ((record.botLaunchRevision ?? 0) < (bot.launchRevision ?? 0) ||
        sharedBotLaunchReconciler.hasPendingSession(bot.id, sessionId))
    ) {
      await reconcileBotSessionLaunchOptions(
        {
          store,
          getBot: lookup.byId,
          settings: () => deps.store().getSettings?.() ?? null
        },
        bot,
        sessionId
      )
    }
  }
}
