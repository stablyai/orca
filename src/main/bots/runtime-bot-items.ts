// The runtime's items host, wired to its stores, chat records and bots.
import type { Bot } from '../../shared/bot-types'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { allLinks } from '../external-conversations/external-conversation-links'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { BotItemsHost, warn, type BotItemsHostDeps } from './bot-items-runtime'
import { BotItemReadEdits, type BotItemReadEditHost } from './bot-item-read-edit'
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

/** The items host with its bots' read-state edits, whose pending reconciles stop when the store closes. */
export class RuntimeBotItemsHost extends BotItemsHost {
  readonly reads: BotItemReadEdits

  constructor(deps: BotItemsHostDeps & { updateBot: BotItemReadEditHost['update'] }) {
    super(deps)
    this.reads = new BotItemReadEdits(
      {
        snapshot: (botId, viewer) =>
          viewer === undefined
            ? this.store().needsYouSnapshot(botId)
            : this.store().needsYouSnapshot(botId, viewer),
        writes: this.itemWrites,
        profile: getProfileUserDataPath,
        update: deps.updateBot
      },
      warn
    )
  }

  override dispose(): void {
    this.reads.storeClosed()
    super.dispose()
  }
}

/** The runtime's items host, reading its store, records and bots per call. */
export function runtimeBotItems(runtime: {
  /** The runtime's bots DB worker, which runs the items store's SQL. */
  db: BotsDbWorkerClient
  workRuntime: BotWorkRuntime
  bots: () => readonly Bot[]
  store: () => RuntimeStore | null
  notify: (scope: BotChangeScope) => void
  sendMail: BotItemsHostDeps['sendMail']
  /** The bot's serialized update, for read-state edits on its items. */
  updateBot: BotItemReadEditHost['update']
}): RuntimeBotItemsHost & {
  numbers: BotItemNumbers
  refreshPrState: (ref: string, signal?: AbortSignal) => Promise<LivePrCheckResult | null>
} {
  const rootOf = (sessionId: string) => {
    const records = readAgentSessionRecordStore()
    return records && isOrcaSessionId(sessionId)
      ? createCanonicalOrcaSessionResolver(records)(sessionId)
      : sessionId
  }
  const host = new RuntimeBotItemsHost({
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
    sendMail: runtime.sendMail,
    updateBot: runtime.updateBot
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
  const disposeHost = host.dispose.bind(host)
  host.dispose = () => {
    disposePrRefreshPool(refreshPrState)
    disposeHost()
  }
  return Object.assign(host, { numbers, refreshPrState })
}
