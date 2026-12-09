// The runtime's items host, wired to its stores, chat records and bots.
import type { Bot } from '../../shared/bot-types'
import { botItemsChangeScope, type BotChangeScope } from '../../shared/bots/bot-change-scope'
import { isOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address'
import { allLinks } from '../external-conversations/external-conversation-links'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { createCanonicalOrcaSessionResolver } from '../runtime/orchestration/addressing/session-lineage/canonical-orca-session-id'
import { readAgentSessionRecordStore } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { BotItemsHost, warn, type BotItemsHostDeps } from './bot-items-runtime'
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
  notifyAutomationLinks: (scope: BotChangeScope) => void
  sendMail: BotItemsHostDeps['sendMail']
}): BotItemsHost & {
  numbers: BotItemNumbers
  refreshPrState: (ref: string, signal?: AbortSignal) => Promise<LivePrCheckResult | null>
  automationChanged: (ids: readonly string[]) => Promise<void>
} {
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
  const disposeHost = host.dispose.bind(host)
  host.dispose = () => {
    disposePrRefreshPool(refreshPrState)
    disposeHost()
  }
  return Object.assign(host, {
    numbers,
    refreshPrState,
    automationChanged: (ids: readonly string[]) =>
      notifyItemsOfAutomationChange(host, ids, runtime.notifyAutomationLinks)
  })
}

/** A live link changed without an item write, so re-read just its Waiting rows. */
export async function notifyItemsOfAutomationChange(
  host: Pick<BotItemsHost, 'openedStore'>,
  ids: readonly string[],
  notify: (scope: BotChangeScope) => void
): Promise<void> {
  const store = host.openedStore()
  if (!store || ids.length === 0) {
    return
  }
  try {
    const uids = await store.itemsLinking('automation', ids)
    if (uids.length === 0 || store !== host.openedStore()) {
      return
    }
    const { items } = await store.viewRows(uids)
    const scope = botItemsChangeScope(items.filter((item) => item.status === 'waiting'))
    if (scope && store === host.openedStore()) {
      notify({ ...scope, kinds: ['automations'] })
    }
  } catch (error) {
    warn(error)
  }
}
