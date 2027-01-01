// The work record as this runtime reads it: links from the conversation store, workers from
// orchestration, workspaces from the runtime's worktrees.
import type { AgentJournalMessageItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type { WorkerGui } from '#shared/orchestration/workers/worker-gui'
import type { WorkerGuiKnown } from '../../runtime/orchestration/mailbox/senders/worker-gui-name'
import { splitWorktreeId } from '#shared/worktree/id'
import {
  findLink,
  findLinkForSession
} from '../../external-conversations/external-conversation-links'
import type { RuntimeStore } from '../../runtime/construction/runtime-store-contract'
import { getProfileUserDataPath } from '../../orca-profiles/profile-storage-paths'
import type { RuntimeHostPart } from '../../runtime/construction/runtime-host-part'
import type { RuntimeOrchestrationPart } from '../../runtime/orchestration/runtime-orchestration-part'
import type { ChatHostRuntime } from '../../runtime/session-tabs/chat/structured-chat-host-contract'
import type { PaneAgentsPart } from '../../runtime/agent-session/status/pane-agents-part'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import {
  BotWorkRecord,
  type BotTurnAddress,
  type BotWorkWorker,
  type BotWorkWorkspace
} from './bot-work-record'
import type { BotWorkWorkspaceReadOptions } from './bot-work-types'
import type { BotWorkHost } from './bot-work-store'
import { botWorkStoreFile, type BotWorkRemote } from './bot-work-ops'
import type { BotsDbWorkerClient } from '../db-worker/bots-db-worker-client'
import type { BotWorkWorkspaceShow } from './bot-work-workspace-show'
import type { ScopedWorktreeReads } from '../../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import { getStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { botSessionCliCommand } from '../chats/bot-session-cli-command'
import { readWorkers } from './bot-work-workers-read'
import { readRemoteWorkspace } from './bot-work-remote-workspace'
import { getRemoteDispatch } from '../../runtime/orchestration/db/remote-owned/remote-dispatch-records'
import {
  isLocalWorkspaceGone,
  readLocalWorkspaceMeta,
  readLocalWorkspacePr,
  repoMatchesPrCacheKeys,
  type BotWorkLinkStore,
  type BotWorkRepo,
  type PrMetaIndexByRepo,
  type RepoCommonDirCache
} from './bot-work-local-workspace'

type TurnMessage = Pick<AgentJournalMessageItem, 'origin'>

export type BotWorkRuntime = ChatHostRuntime & {
  parts: {
    host: Pick<RuntimeHostPart, 'getAgentStatusSnapshotFn'>
    orchestration: Pick<
      RuntimeOrchestrationPart,
      | 'getOrchestrationDb'
      | 'resolveOrchestrationWorkerServer'
      | 'callOrchestrationWorkerServer'
      | 'getOrchestrationFleetAgentStatusSnapshot'
    >
    agents: Pick<PaneAgentsPart, 'checkTerminalAgentPresence'>
    /** Late: mail is built after the bots; test stubs that predate the GUI label omit it. */
    mail?: {
      orchestrationSenderNames?: {
        workerGui?(dispatchId: string): WorkerGui
        workerGuiMany?(entries: readonly WorkerGuiKnown[]): Map<string, WorkerGui>
      }
    }
  }
  showManagedTerminalWorkspace: BotWorkWorkspaceShow
  linkStore: () => BotWorkLinkStore | null
}

/** 'local', or the paired server a Dispatch runs on: federated, or the server's own. */
export function botWorkHostOf(db: OrchestrationDb, dispatchId: string): BotWorkHost {
  return (
    db.federatedDispatches.getFederatedDispatch(dispatchId)?.environment_id ??
    getRemoteDispatch(db, dispatchId)?.environment_id ??
    'local'
  )
}

/** One batch's workspace reader; `reads`: its repo reads, `exists`: its path checks, both shared
 *  across every workspace in the batch so duplicate paths and worktrees are probed at most once. */
export function workspaceReader(
  runtime: BotWorkRuntime,
  reads: ScopedWorktreeReads = new Map(),
  exists = new Map<string, Promise<boolean>>()
): (
  worker: BotWorkWorker,
  options?: BotWorkWorkspaceReadOptions & { skipGoneCheck?: boolean; prOnly?: boolean }
) => Promise<BotWorkWorkspace | 'gone' | null> {
  const localCache = new Map<string, Promise<BotWorkWorkspace>>()
  const prOnlyCache = new Map<string, Promise<BotWorkWorkspace | null>>()
  const goneCache = new Map<string, Promise<boolean>>()
  const remoteCache = new Map<string, Promise<BotWorkWorkspace | null>>()
  const prMetaIndexByRepo: PrMetaIndexByRepo = new Map()
  const repoCommonDirCache: RepoCommonDirCache = new Map()
  let cachedRepos: readonly BotWorkRepo[] | null = null
  const reposById = new Map<string, BotWorkRepo>()
  let cachedPrCache: object | null = null
  let openKeys: string[] = []
  let anyKeys: string[] = []
  const openPrByRepo = new Map<string, boolean>()
  const anyPrByRepo = new Map<string, boolean>()

  const findRepo = (repos: readonly BotWorkRepo[], repoId: string): BotWorkRepo | undefined => {
    if (repos !== cachedRepos) {
      cachedRepos = repos
      reposById.clear()
      for (const entry of repos) {
        if (!reposById.has(entry.id)) {
          reposById.set(entry.id, entry)
        }
      }
    }
    return reposById.get(repoId)
  }

  const syncPrCache = (prCache: ReturnType<RuntimeStore['getGitHubCache']>['pr']): void => {
    if (prCache !== cachedPrCache) {
      cachedPrCache = prCache
      openKeys = []
      anyKeys = []
      for (const [key, entry] of Object.entries(prCache)) {
        if (entry?.data == null) {
          continue
        }
        anyKeys.push(key)
        const state = entry.data.state
        if (state === 'open' || state === 'draft') {
          openKeys.push(key)
        }
      }
      openPrByRepo.clear()
      anyPrByRepo.clear()
    }
  }

  const hasOpenPr = (
    repo: BotWorkRepo,
    prCache: ReturnType<RuntimeStore['getGitHubCache']>['pr']
  ): boolean => {
    syncPrCache(prCache)
    let answer = openPrByRepo.get(repo.id)
    if (answer === undefined) {
      answer = repoMatchesPrCacheKeys(repo, openKeys)
      openPrByRepo.set(repo.id, answer)
    }
    return answer
  }

  const hasAnyPr = (
    repo: BotWorkRepo,
    prCache: ReturnType<RuntimeStore['getGitHubCache']>['pr']
  ): boolean => {
    syncPrCache(prCache)
    let answer = anyPrByRepo.get(repo.id)
    if (answer === undefined) {
      answer = repoMatchesPrCacheKeys(repo, anyKeys)
      anyPrByRepo.set(repo.id, answer)
    }
    return answer
  }

  const checkGone = (
    worktreeId: string,
    repo: BotWorkRepo,
    parsed: { worktreePath: string }
  ): Promise<boolean> => {
    let pending = goneCache.get(worktreeId)
    if (!pending) {
      pending = isLocalWorkspaceGone(repo, parsed, exists)
      goneCache.set(worktreeId, pending)
    }
    return pending
  }

  return async (worker, options) => {
    if (worker.host !== 'local') {
      return options?.openPrOnly || options?.prOnly
        ? null
        : readRemoteWorkspace(runtime, worker, remoteCache)
    }
    if (!worker.worktreeId) {
      return null
    }
    const existingFull = localCache.get(worker.worktreeId)
    if (existingFull) {
      return existingFull
    }
    if (options?.prOnly && options.skipGoneCheck) {
      const existingPr = prOnlyCache.get(worker.worktreeId)
      if (existingPr) {
        return existingPr
      }
    }
    const store = runtime.linkStore()
    const parsed = splitWorktreeId(worker.worktreeId)
    if (!store || !parsed) {
      return null
    }
    const repo = findRepo(store.getRepos(), parsed.repoId)
    if (!repo) {
      return null
    }
    if (options?.skipGoneCheck) {
      if (options.openPrOnly && !hasOpenPr(repo, store.getGitHubCache().pr)) {
        return null
      }
      if (options.prOnly && !options.openPrOnly && !hasAnyPr(repo, store.getGitHubCache().pr)) {
        return null
      }
    } else if (await checkGone(worker.worktreeId, repo, parsed)) {
      return 'gone'
    }
    if (options?.openPrOnly && !hasOpenPr(repo, store.getGitHubCache().pr)) {
      return null
    }
    if (options?.prOnly) {
      if (!options.openPrOnly && !hasAnyPr(repo, store.getGitHubCache().pr)) {
        return null
      }
      const fullAfterAwait = localCache.get(worker.worktreeId)
      if (fullAfterAwait) {
        return fullAfterAwait
      }
      let prRead = prOnlyCache.get(worker.worktreeId)
      if (!prRead) {
        prRead = readLocalWorkspacePr(
          runtime.showManagedTerminalWorkspace,
          store,
          repo,
          worker.worktreeId,
          parsed,
          reads,
          prMetaIndexByRepo,
          repoCommonDirCache
        )
        prOnlyCache.set(worker.worktreeId, prRead)
      }
      return prRead
    }
    let read = localCache.get(worker.worktreeId)
    if (!read) {
      read = readLocalWorkspaceMeta(
        runtime.showManagedTerminalWorkspace,
        store,
        repo,
        worker.worktreeId,
        reads
      )
      localCache.set(worker.worktreeId, read)
    }
    return read
  }
}

/** The bot conversation a session's turn came from. A bot's Chat is its owner's too, so there only
 *  a connector's message names one; its link then names the conversation that wrote last. A thread's
 *  chat keeps its thread for an owner's message typed in Orca, which is marked asked in the app. */
async function readTurnAddress(
  runtime: BotWorkRuntime,
  sessionId: string,
  message: TurnMessage
): Promise<BotTurnAddress | null> {
  const store = runtime.linkStore()
  if (!store) {
    return null
  }
  const link = findLinkForSession(store, sessionId)?.link
  if (!link?.bot) {
    return null
  }
  if (link.bot.kind === 'bot-chat' && message.origin !== 'connector') {
    return null
  }
  return {
    botId: link.bot.botId,
    address: { source: link.source, externalId: link.externalId },
    ...(message.origin === 'connector' ? {} : { askedInApp: true })
  }
}

/** `db`: the runtime's bots DB worker, which runs the store's SQL. */
export function runtimeBotWork(
  runtime: BotWorkRuntime,
  db: Pick<BotsDbWorkerClient, 'work'>
): BotWorkRecord {
  const stores = new Map<string, BotWorkRemote>()
  return new BotWorkRecord({
    // Per profile: a profile switch reads that profile's record.
    store: () => {
      const path = botWorkStoreFile(getProfileUserDataPath())
      const store = stores.get(path) ?? db.work(path)
      stores.set(path, store)
      return store
    },
    workers: (dispatchIds) => readWorkers(runtime, dispatchIds),
    workspaces: () => workspaceReader(runtime),
    turnAddress: (sessionId, message) => readTurnAddress(runtime, sessionId, message),
    cliCommand: botSessionCliCommand,
    conversationTitle: (address) => {
      if (address.source === 'chat') {
        const chat = getStructuredAgentSessionHost()?.deps.store.getConversation(address.externalId)
        return chat?.conversationName || null
      }
      const store = runtime.linkStore()
      return (store && findLink(store, address)?.link.title) || null
    }
  })
}
