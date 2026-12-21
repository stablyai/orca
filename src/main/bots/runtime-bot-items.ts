// The runtime's items host, wired to its stores, chat records and bots.
import { botSlackApps, type Bot } from '../../shared/bot-types'
import type { BotItemCommitted, ItemThreadBinding } from '../../shared/bots/bot-item-committed'
import type { ItemReminders } from './bot-item-reminders'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { slackPlaceOf } from '../../shared/connectors/slack-mirror-state'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { PluginEventPayload } from '../../shared/plugins/events/plugin-events'
import { allLinks, readLinks } from '../external-conversations/external-conversation-links'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { BotItemsHost, type BotItemsHostDeps } from './bot-items-runtime'
import { installBotItemSlackQuestionCardsReader } from './bot-item-question-origin-card'
import { BotItemNumbers } from './bot-item-numbers'
import {
  disposePrRefreshPool,
  fetchLiveBotItemPrState,
  type LivePrCheckResult
} from './bot-item-close-guard'
import { botItemsStoreFile } from './bot-items-input'
import { access } from 'node:fs/promises'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { BotWorkRuntime } from './bot-work-runtime'
import type { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'

/** The runtime's items host, reading its store, records and bots per call. */
export function runtimeBotItems(runtime: {
  /** The runtime's bots DB worker, which runs the items store's SQL. */
  db: BotsDbWorkerClient
  workRuntime: BotWorkRuntime
  bots: () => readonly Bot[]
  store: () => RuntimeStore | null
  notify: (scope: BotChangeScope) => void
  sendMail: BotItemsHostDeps['sendMail']
}): BotItemsHost & {
  reminders?: ItemReminders
  threadRemoved: (botId: string, binding: ItemThreadBinding) => boolean
  threadOf: (event: BotItemCommitted) => ItemThreadBinding | null
  numbers: BotItemNumbers
  publishCommittedTo: (
    publish: (item: PluginEventPayload<'bot.item.committed'>) => void,
    interested?: () => boolean
  ) => void
  refreshPrState: (ref: string, signal?: AbortSignal) => Promise<LivePrCheckResult | null>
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
  const host = new BotItemsHost({
    workRuntime: runtime.workRuntime,
    db: runtime.db,
    bots: runtime.bots,
    githubCache: () => runtime.store()?.getGitHubCache() ?? { pr: {}, issue: {} },
    automations: () => runtime.store()?.listAutomations?.() ?? [],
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
    automationRunChats: () =>
      (runtime.store()?.listAutomationRuns?.() ?? []).flatMap((run) =>
        run.chatSessionId ? [run.chatSessionId] : []
      ),
    notify: runtime.notify,
    sendMail: runtime.sendMail
  })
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
  let publish: ((item: PluginEventPayload<'bot.item.committed'>) => void) | undefined
  let interested: (() => boolean) | undefined
  const publishCommittedTo = (listener: NonNullable<typeof publish>, wants?: () => boolean) => {
    interested = wants
    publish = listener
  }
  const result: ReturnType<typeof runtimeBotItems> = Object.assign(host, {
    numbers,
    refreshPrState,
    publishCommittedTo,
    threadOf,
    threadRemoved: (botId: string, binding: ItemThreadBinding) => {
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
  })
  runtime.db.recoverReminders = () => result.reminders?.start()
  runtime.db.reminderScope = (path) => {
    if (!result.reminders || path !== botItemsStoreFile(getProfileUserDataPath())) {
      return
    }
    const botId = result.reminders.activeBot()
    const bot = runtime.bots().find(({ id }) => id === botId)
    const threads = bot && !bot.paused && threadsFor(bot)
    return botId && threads && threads.size ? { botId, threads } : undefined
  }
  runtime.db.onItemsCommitted = (path, event) => {
    if (path !== botItemsStoreFile(getProfileUserDataPath())) {
      return
    }
    try {
      result.reminders?.committed(event)
    } finally {
      // The worker may have staged native mail before Bots was switched off.
      if (
        !event.reminder &&
        publish &&
        result.reminders?.activeBot() !== event.botId &&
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
    result.reminders?.start(botId)
  }
  const disposeHost = host.dispose.bind(host)
  host.dispose = () => {
    result.reminders?.stop()
    runtime.db.recoverReminders = undefined
    runtime.db.reminderScope = undefined
    runtime.db.onItemsCommitted = undefined
    disposePrRefreshPool(refreshPrState)
    disposeHost()
  }
  return result
}
