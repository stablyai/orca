// The work record as this runtime reads it: links from the conversation store, workers from
// orchestration, workspaces from the runtime's worktrees.
import { existsSync } from 'node:fs'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { Tab } from '../../shared/workspace-layout/tab-groups/tab-types'
import {
  getRepoExecutionHostId,
  LOCAL_EXECUTION_HOST_ID
} from '../../shared/execution-host/execution-host'
import { splitWorktreeId } from '../../shared/worktree/id'
import { parseWslUncPath } from '../../shared/file-access/wsl-paths'
import {
  findLink,
  findLinkForSession,
  type ExternalConversationLinkStore
} from '../external-conversations/external-conversation-links'
import { readWorkspaceReviewPR } from '../../shared/sidebar-list/feed-facts/workspace-review-facts'
import { getGitHubPRCacheKeyCandidates } from '../../shared/github/cache/github-cache-key'
import type { RuntimeStore } from '../runtime/construction/runtime-store-contract'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import {
  BotWorkRecord,
  type BotTurnAddress,
  type BotWorkWorker,
  type BotWorkWorkspace
} from './bot-work-record'
import type { BotWorkWorkspaceReadOptions } from './bot-work-types'
import type { BotWorkHost } from './bot-work-store'
import { botWorkStoreFile, type BotWorkRemote } from './bot-work-ops'
import type { BotsDbWorkerClient } from './db-worker/bots-db-worker-client'
import type { BotWorkWorkspaceShow } from './bot-work-workspace-show'
import type { ScopedWorktreeReads } from '../runtime/workspaces/catalog/scoped-worktree-row-resolution'
import { getStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { readWorkers } from './bot-work-workers-read'
import { readRemoteWorkspace } from './bot-work-remote-workspace'
import { getRemoteDispatch } from '../runtime/orchestration/db/remote-owned/remote-dispatch-records'

type TurnMessage = Pick<AgentJournalMessageItem, 'origin'>

export type BotWorkRuntime = Pick<
  OrcaRuntimeService,
  | 'getOrchestrationDb'
  | 'resolveOrchestrationWorkerServer'
  | 'callOrchestrationWorkerServer'
  | 'getOrchestrationFleetAgentStatusSnapshot'
  | 'ensureStructuredAgentSessionHost'
  | 'getAgentStatusSnapshotFn'
> & {
  showManagedTerminalWorkspace: BotWorkWorkspaceShow
  savedChatTabs?: (workspaceId: string) => readonly Tab[] | undefined
  linkStore: () =>
    | (ExternalConversationLinkStore & {
        getRepos: () => readonly Repo[]
        getGitHubCache: RuntimeStore['getGitHubCache']
      })
    | null
}

type Repo = ReturnType<ExternalConversationLinkStore['getRepos']>[number]

/** 'local', or the paired server a Dispatch runs on: federated, or the server's own. */
export function botWorkHostOf(db: OrchestrationDb, dispatchId: string): BotWorkHost {
  return (
    db.getFederatedDispatch(dispatchId)?.environment_id ??
    getRemoteDispatch(db, dispatchId)?.environment_id ??
    'local'
  )
}

function openPrCacheKeys(
  prCache: Readonly<Record<string, { data: { state?: string } | null } | undefined>>
): string[] {
  const keys: string[] = []
  for (const [key, entry] of Object.entries(prCache)) {
    const state = entry?.data?.state
    if (state === 'open' || state === 'draft') {
      keys.push(key)
    }
  }
  return keys
}

function repoHasOpenPr(repo: Repo, openKeys: readonly string[]): boolean {
  if (openKeys.length === 0) {
    return false
  }
  const prefixes = getGitHubPRCacheKeyCandidates(repo, '')
  const active =
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID ? prefixes : prefixes.slice(0, 1)
  return openKeys.some((key) => active.some((prefix) => key.startsWith(prefix)))
}

/** One batch's workspace reader; `reads`: its repo reads, `exists`: its path checks, both shared
 *  across every workspace in the batch so duplicate paths and worktrees are probed at most once. */
export function workspaceReader(
  runtime: BotWorkRuntime,
  reads: ScopedWorktreeReads = new Map(),
  exists = new Map<string, boolean>()
): (
  worker: BotWorkWorker,
  options?: BotWorkWorkspaceReadOptions & { skipGoneCheck?: boolean }
) => Promise<BotWorkWorkspace | 'gone' | null> {
  const localCache = new Map<string, Promise<BotWorkWorkspace | 'gone' | null>>()
  const remoteCache = new Map<string, Promise<BotWorkWorkspace | null>>()
  let cachedRepos: readonly Repo[] | null = null
  const reposById = new Map<string, Repo>()
  let cachedPrCache: object | null = null
  let openKeys: string[] = []
  const openPrByRepo = new Map<string, boolean>()

  const findRepo = (repos: readonly Repo[], repoId: string): Repo | undefined => {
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

  const hasOpenPr = (
    repo: Repo,
    prCache: ReturnType<RuntimeStore['getGitHubCache']>['pr']
  ): boolean => {
    if (prCache !== cachedPrCache) {
      cachedPrCache = prCache
      openKeys = openPrCacheKeys(prCache)
      openPrByRepo.clear()
    }
    let answer = openPrByRepo.get(repo.id)
    if (answer === undefined) {
      answer = repoHasOpenPr(repo, openKeys)
      openPrByRepo.set(repo.id, answer)
    }
    return answer
  }

  return async (worker, options) => {
    if (worker.host !== 'local') {
      return options?.openPrOnly ? null : readRemoteWorkspace(runtime, worker, remoteCache)
    }
    if (!worker.worktreeId) {
      return null
    }
    const existing = localCache.get(worker.worktreeId)
    if (existing) {
      return existing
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
    if (
      options?.openPrOnly &&
      options.skipGoneCheck &&
      !hasOpenPr(repo, store.getGitHubCache().pr)
    ) {
      return null
    }
    if (isLocalWorkspaceGone(repo, parsed, exists)) {
      const gone = Promise.resolve<'gone'>('gone')
      localCache.set(worker.worktreeId, gone)
      return gone
    }
    if (options?.openPrOnly && !hasOpenPr(repo, store.getGitHubCache().pr)) {
      return null
    }
    const read = readLocalWorkspaceMeta(runtime, store, repo, worker.worktreeId, reads)
    localCache.set(worker.worktreeId, read)
    return read
  }
}

/** `check`'s answer under `key`, asked once per batch. */
function existsOnce(key: string, check: () => boolean, known: Map<string, boolean>): boolean {
  const answer = known.get(key) ?? check()
  known.set(key, answer)
  return answer
}

/** Only this machine's own disk proves a deletion, with the repository still there: an SSH host,
 *  a stopped WSL distro or an unmounted drive proves nothing. */
function isLocalWorkspaceGone(
  repo: Repo,
  parsed: { worktreePath: string },
  exists: Map<string, boolean>
): boolean {
  return (
    getRepoExecutionHostId(repo) === LOCAL_EXECUTION_HOST_ID &&
    !parseWslUncPath(parsed.worktreePath) &&
    !existsOnce(`worktree:${parsed.worktreePath}`, () => existsSync(parsed.worktreePath), exists) &&
    // Probe the repo path fresh on a missing worktree so a volume lost mid-batch never closes rows.
    existsSync(repo.path)
  )
}

/** One of this host's surviving worktrees as the work record reads it. */
async function readLocalWorkspaceMeta(
  runtime: BotWorkRuntime,
  store: NonNullable<ReturnType<BotWorkRuntime['linkStore']>>,
  repo: Repo,
  worktreeId: string,
  reads: ScopedWorktreeReads
): Promise<BotWorkWorkspace> {
  const worktree = await runtime.showManagedTerminalWorkspace(`id:${worktreeId}`, undefined, reads)
  // The PR the workspace's row shows: the desktop's cached read, never a GitHub call of its own.
  const pr = readWorkspaceReviewPR(worktree, repo, store.getGitHubCache().pr)
  return {
    name: worktree.displayName || worktree.branch,
    branch: worktree.branch || null,
    head: worktree.head,
    pullRequest: pr
      ? {
          number: pr.number,
          url: pr.url,
          state: pr.state,
          checks: pr.checksStatus,
          review: pr.reviewDecision ?? null,
          headSha: pr.headSha ?? null
        }
      : null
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
