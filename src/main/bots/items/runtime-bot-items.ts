// The runtime's items host, wired to its stores, chat records and bots.
import { onBotItemMail } from './bot-item-comment-mail'
import { botSlackApps, type Bot } from '../../../shared/bot-types'
import type { BotItemCommitted, ItemThreadBinding } from '#shared/bots/items/bot-item-committed'
import type { ItemReminders } from './bot-item-reminders'
import { slackPlaceOf } from '#shared/connectors/slack-mirror-state'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import type { PluginBotItemCommittedPayload } from '#shared/plugins/events/plugin-events'
import type { BotChangeScope } from '../../../shared/bots/core/bot-change-scope'
import { isOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address'
import { allLinks, readLinks } from '../../external-conversations/external-conversation-links'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { createCanonicalOrcaSessionResolver } from '../../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { BotItemsHost, warn, type BotItemsHostDeps } from './bot-items-runtime'
import { installBotItemSlackQuestionCardsReader } from './bot-item-question-origin-card'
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
  store: () => RuntimeStore | null
  notify: (scope: BotChangeScope) => void
  announcedQuestions: AnnouncedBotItemQuestions
  sendMail: BotItemsHostDeps['sendMail']
  /** The orchestration database when it exists; reading never creates it. */
  orchestrationDb: () => OrchestrationDb | null
}): BotItemsHost & {
  reminderStore: BotsDbWorkerClient['reminders']
  reminders?: ItemReminders
  threadRemoved: (botId: string, binding: ItemThreadBinding) => boolean
  threadOf: (event: BotItemCommitted) => ItemThreadBinding | null
  numbers: BotItemNumbers
  publishCommittedTo: (
    publish: (item: PluginBotItemCommittedPayload) => void,
    interested?: () => boolean
  ) => void
  refreshPrState: (ref: string, signal?: AbortSignal) => Promise<LivePrCheckResult | null>
  withdrawReplacedQuestion: (uid: string) => void
} {
  const readSlackQuestionCards = () =>
    runtime.store()?.getSettings?.()?.experimentalSlackQuestionCards === true
  installBotItemSlackQuestionCardsReader(readSlackQuestionCards)
  runtime.db.setSlackIntentsEnabledReader(readSlackQuestionCards)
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
    afterWrite: () => result.reminders?.recheck(),
    sendMail: runtime.sendMail
  })
  const stopMailNotices = onBotItemMail(
    () => runtime.workRuntime.getOrchestrationDb(),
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
  const withdrawReplacedQuestion = (uid: string): void =>
    withdrawBotItemQuestion(runtime.announcedQuestions, uid, true)
  const { threadsFor, threadOf, threadRemoved } = itemThreadBindings(runtime, rootOf)
  let publish: ((item: PluginBotItemCommittedPayload) => void) | undefined
  let interested: (() => boolean) | undefined
  const publishCommittedTo = (listener: NonNullable<typeof publish>, wants?: () => boolean) => {
    interested = wants
    publish = listener
  }
  const result: ReturnType<typeof runtimeBotItems> = Object.assign(host, {
    reminderStore: (path: string) => runtime.db.reminders(path),
    withdrawReplacedQuestion,
    numbers,
    refreshPrState,
    publishCommittedTo,
    threadOf,
    threadRemoved
  })
  runtime.db.recoverReminders = () => result.reminders?.start()
  runtime.db.prepareItemWrite = (path) => {
    if (path !== botItemsStoreFile(getProfileUserDataPath())) {
      return
    }
    const dispatchedAt = Date.now()
    const bots = runtime.bots()
    const botId = result.reminders?.activeBot()
    const bot = bots.find((entry) => entry.id === botId)
    const threads = bot && !bot.paused ? threadsFor(bot) : undefined
    return {
      dispatchedAt,
      native: botId ? { botId, threads: threads ?? new Map() } : undefined,
      pluginBots: new Set(bots.filter((b) => !b.paused && b.id !== botId).map((b) => b.id))
    }
  }
  runtime.db.onItemsCommitted = (path, event, write) => {
    if (path !== botItemsStoreFile(getProfileUserDataPath())) {
      return
    }
    try {
      result.reminders?.committed(event, write.dispatchedAt)
    } finally {
      if (
        !event.reminder &&
        publish &&
        write.pluginBots.has(event.botId) &&
        interested?.() !== false
      ) {
        const found = threadOf(event)
        const slack = found && slackPlaceOf(found.externalId)
        if (found && slack?.threadTs) {
          const { itemId, eventId, botId, status, occurredAt } = event
          publish({
            itemId,
            eventId,
            botId,
            status,
            occurredAt,
            workspaceId: found.workspaceId,
            slack: { ...slack, threadTs: slack.threadTs }
          })
        }
      }
    }
  }
  const forgetBot = host.forgetBot.bind(host)
  host.forgetBot = async (botId) => {
    await forgetBot(botId)
    retireAnswered()
    result.reminders?.start(botId)
  }
  const disposeHost = host.dispose.bind(host)
  host.dispose = () => {
    result.reminders?.stop()
    runtime.db.recoverReminders = undefined
    runtime.db.prepareItemWrite = undefined
    runtime.db.onItemsCommitted = undefined
    stopMailNotices()
    disposePrRefreshPool(refreshPrState)
    disposeHost()
  }
  return result
}

function itemThreadBindings(
  runtime: Pick<Parameters<typeof runtimeBotItems>[0], 'bots' | 'store'>,
  rootOf: (sessionId: string) => string
) {
  const threadsFor = (bot: Bot) => {
    const store = runtime.store()
    if (!store) {
      return
    }
    const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
    const threads = new Map<string, ItemThreadBinding>()
    const seen = new Set<string>()
    for (const link of readLinks(store, { worktreeId: workspaceId, sshHostId: null })) {
      if (link.source !== 'slack' || link.bot?.kind !== 'bot' || link.bot.botId !== bot.id) {
        continue
      }
      const chatId = rootOf(link.sessionId)
      if (seen.has(chatId)) {
        threads.delete(chatId)
        continue
      }
      seen.add(chatId)
      if (link.muted || link.mirrorBlocked) {
        continue
      }
      const slack = slackPlaceOf(link.externalId)
      if (!slack?.threadTs || !botSlackApps(bot).some(({ teamId }) => teamId === slack.teamId)) {
        continue
      }
      const { sessionId, externalId, createdAt } = link
      threads.set(chatId, { workspaceId, sessionId, externalId, createdAt })
    }
    return threads
  }
  const threadOf = ({ botId, chatId }: BotItemCommitted) => {
    const bot = runtime.bots().find(({ id }) => id === botId)
    return bot && !bot.paused ? (threadsFor(bot)?.get(chatId) ?? null) : null
  }
  const threadRemoved = (botId: string, binding: ItemThreadBinding) => {
    const store = runtime.store()
    const bot = runtime.bots().find((b) => b.id === botId)
    if (!bot) {
      const roster = store?.getBotsIncludingPending?.() ?? store?.getBots?.()
      return roster !== undefined && !roster.some((entry) => entry.id === botId)
    }
    if (!store || bot.paused || !store.getFolderWorkspace?.(bot.folderWorkspaceId)) {
      return false
    }
    const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
    return (
      worktreeId !== binding.workspaceId ||
      !readLinks(store, { worktreeId, sshHostId: null }).some(
        (link) =>
          link.source === 'slack' &&
          link.bot?.kind === 'bot' &&
          link.bot.botId === botId &&
          link.sessionId === binding.sessionId &&
          link.externalId === binding.externalId &&
          link.createdAt === binding.createdAt
      )
    )
  }
  return { threadsFor, threadOf, threadRemoved }
}
