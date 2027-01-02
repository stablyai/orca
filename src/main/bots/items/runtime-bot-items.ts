// The runtime's items host, wired to its stores, chat records and bots.
import { onBotItemMail } from './bot-item-comment-mail'
import type { Bot } from '../../../shared/bot-types'
import type { BotChangeScope } from '../../../shared/bots/core/bot-change-scope'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { BoundedMap } from '#shared/collections/bounded-map'
import { allLinks } from '../../external-conversations/external-conversation-links'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { BotItemsHost, warn, type BotItemsHostDeps } from './bot-items-runtime'
import { BotItemNumbers } from './bot-item-numbers'
import {
  retireAnsweredBotItemQuestions,
  withdrawBotItemQuestion,
  type AnnouncedBotItemQuestions
} from './bot-item-question-notice'
import {
  disposePrRefreshPool,
  fetchLiveBotItemPrState,
  type LivePrCheckResult
} from './bot-item-close-guard'
import { botItemsStoreFile } from './bot-items-input'
import { access } from 'node:fs/promises'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { BotWorkRuntime } from '../work/bot-work-runtime'
import type { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'

/** The runtime's items host, reading its store, records and bots per call. */
export function runtimeBotItems(runtime: {
  /** The runtime's bots DB worker, which runs the items store's SQL. */
  db: BotsDbWorkerClient
  workRuntime: BotWorkRuntime
  bots: () => readonly Bot[]
  restingBots: () => readonly Bot[]
  store: () => RuntimeStore | null
  notify: (scope: BotChangeScope) => void
  announcedQuestions: AnnouncedBotItemQuestions
  sendMail: BotItemsHostDeps['sendMail']
  /** The orchestration database when it exists; reading never creates it. */
  orchestrationDb: () => OrchestrationDb | null
}): BotItemsHost & {
  numbers: BotItemNumbers
  refreshPrState: (ref: string, signal?: AbortSignal) => Promise<LivePrCheckResult | null>
  withdrawReplacedQuestion: (uid: string) => void
  noteAskedOwnerInTurn: (
    sessionId: string,
    turnId: string,
    askNotificationId: string,
    startedAt?: number
  ) => void
  askedOwnerInTurn: (sessionId: string, turnId: string, startedAt?: number) => boolean
  recordAskedOwnerCoverage: (attentionKey: string, sessionId: string, turnId: string | null) => void
  coverageAskNotificationId: (attentionKey: string) => string | undefined
} {
  const askedOwnerTurns = new BoundedMap<
    string,
    { turnId: string; startedAt?: number; askNotificationId: string }
  >({
    maxEntries: 512
  })
  const suppressedCompletionAsks = new BoundedMap<string, string>({ maxEntries: 512 })
  const rootOf = (sessionId: string) => {
    const records = readAgentSessionRecordStore()
    return records && isOrcaSessionId(sessionId)
      ? createCanonicalOrcaSessionResolver(records)(sessionId)
      : sessionId
  }
  const retireAnswered = (changedUids?: readonly string[]): void => {
    const store = host.openedStore()
    if (store) {
      void retireAnsweredBotItemQuestions(runtime.announcedQuestions, store, changedUids).catch(
        warn
      )
    }
  }
  const host = new BotItemsHost({
    workRuntime: runtime.workRuntime,
    db: runtime.db,
    bots: runtime.bots,
    restingBots: runtime.restingBots,
    goneBots: () => runtime.store()?.parts.bots.getGoneBots() ?? new Set(),
    githubCache: () => runtime.store()?.getGitHubCache() ?? { pr: {}, issue: {} },
    automations: () => runtime.store()?.listAutomations() ?? [],
    chatTitle: (chatId) =>
      readAgentSessionRecordStore()?.getRecord(chatId)?.conversationName ?? null,
    chatExists: (chatId) => {
      const records = readAgentSessionRecordStore()
      return !records || Boolean(records.getRecord(chatId))
    },
    chatRoot: rootOf,
    threadChats: () => {
      const store = runtime.store()
      return store
        ? [...allLinks(store)].map(({ link }) => ({
            sessionId: link.sessionId,
            title: link.title ?? null
          }))
        : []
    },
    automationRunChat: (chatId) =>
      (runtime.store()?.listAutomationRuns() ?? []).some((run) =>
        Boolean(run.chatSessionId && rootOf(run.chatSessionId) === chatId)
      ) ||
      Boolean(
        runtime.orchestrationDb()?.botConversationActsFor.getBotConversationActsFor(chatId)
          ?.automationId
      ),
    notify: (scope) => {
      runtime.notify(scope)
      if (scope.itemUids) {
        retireAnswered(Object.values(scope.itemUids).flat())
      }
    },
    sendMail: runtime.sendMail
  })
  const stopMailNotices = onBotItemMail(
    () => runtime.workRuntime.parts.orchestration.getOrchestrationDb(),
    runtime.notify
  )
  // Which item numbers an agent's link may name; a profile without an items file has none.
  const numbers = new BotItemNumbers(async () => {
    const opened = await access(botItemsStoreFile(getProfileUserDataPath())).then(
      () => true,
      () => false
    )
    return opened ? await host.store(false).newestNumber() : 0
  })
  const refreshPrState = (ref: string, signal?: AbortSignal) =>
    fetchLiveBotItemPrState(ref, runtime.store(), Date.now, signal)
  const forgetBot = host.forgetBot.bind(host)
  host.forgetBot = async (botId) => {
    await forgetBot(botId)
    // It closes the bot's items without a change naming them.
    retireAnswered()
  }
  const disposeHost = host.dispose.bind(host)
  host.dispose = () => {
    askedOwnerTurns.clear()
    suppressedCompletionAsks.clear()
    stopMailNotices()
    disposePrRefreshPool(refreshPrState)
    disposeHost()
  }
  const withdrawReplacedQuestion = (uid: string): void =>
    withdrawBotItemQuestion(runtime.announcedQuestions, uid, true)
  const noteAskedOwnerInTurn = (
    sessionId: string,
    turnId: string,
    askNotificationId: string,
    startedAt?: number
  ): void => {
    askedOwnerTurns.set(sessionId, {
      turnId,
      askNotificationId,
      ...(startedAt !== undefined ? { startedAt } : {})
    })
  }
  const askedOwnerInTurn = (sessionId: string, turnId: string, startedAt?: number): boolean => {
    const recorded = askedOwnerTurns.get(sessionId)
    return recorded !== undefined && recorded.turnId === turnId && recorded.startedAt === startedAt
  }
  const recordAskedOwnerCoverage = (
    attentionKey: string,
    sessionId: string,
    turnId: string | null
  ): void => {
    const recorded = turnId !== null ? askedOwnerTurns.get(sessionId) : undefined
    if (recorded && recorded.turnId === turnId) {
      suppressedCompletionAsks.set(attentionKey, recorded.askNotificationId)
    } else {
      suppressedCompletionAsks.delete(attentionKey)
    }
  }
  const coverageAskNotificationId = (attentionKey: string): string | undefined =>
    suppressedCompletionAsks.get(attentionKey)
  return Object.assign(host, {
    numbers,
    refreshPrState,
    withdrawReplacedQuestion,
    noteAskedOwnerInTurn,
    askedOwnerInTurn,
    recordAskedOwnerCoverage,
    coverageAskNotificationId
  })
}
