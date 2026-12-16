import { botRefKey, callBotRpc, type BotRef } from '@/lib/bot-hosts'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { useAppStore } from '@/store/index'
import { selectWorkspaceByHostTarget } from '@/store/workspaces/selection/workspace-host-target'
import { chatPaneKeySessionId } from '../../../../../shared/agent-session/view/chat-pane-address'
import { getOrcaDispatchTaskId } from '../../../../../shared/agent-status/presentation/agent-row-primary-text'
import type { BotChatTreeChat, BotChatTreeRead } from '../../../../../shared/bots/bot-chat-tree'
import { BoundedMap } from '../../../../../shared/collections/bounded-map'
import { PrioritySemaphore } from '../../../../../shared/concurrency/priority-semaphore'
import {
  ORCHESTRATION_SESSION_WORKERS_METHOD,
  type OrchestrationSessionWorkersResult
} from '../../../../../shared/orchestration-session-workers'
import { sessionIdFromStructuredWorkerIncarnation } from '../../../../../shared/orchestration/workers/structured-worker-incarnation'
import {
  isRecoverableRemoteRuntimeConnectionError,
  toRemoteRuntimeClientErrorLike
} from '../../../../../shared/remote-runtime/remote-runtime-client-error-classification'
import { hostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'
import { dashboardWorkerOrigin } from './dashboard-worker-origin'

type RunWorker = {
  runId: string
  server?: string
  resource: { worktreeId: string | null; endpointIncarnation: string | null } | null
}
type ReadFailure = { key: string; retryAt: number }
type Scan = (keys: ReadonlySet<string> | null, failure?: ReadFailure) => void
type PendingRead = {
  listeners: Map<Scan, Set<string>>
  candidates: Map<string, string | null>
  retries: number
  retryTimer?: ReturnType<typeof setTimeout>
}
type WorkerHistory = { workers: Set<string>; misses: Map<string, string | null> }
const retryDelaysMs = [1_000, 3_000]
const slots = new PrioritySemaphore(2)
const pending = new Map<string, PendingRead>()
const history = new BoundedMap<string, WorkerHistory>({ maxEntries: 256 })
const sessions = new WeakMap<BotChatTreeRead, Set<string>>()
const background = { background: true, suppressFeatureInteraction: true }

export function dashboardWorkerSessions(tree: BotChatTreeRead): Iterable<string> {
  return tree.workerSessionIds ?? sessions.get(tree) ?? []
}

async function readSession(bot: BotRef, session: string): Promise<Set<string>> {
  const { workers } = await callBotRpc<OrchestrationSessionWorkersResult>(
    bot,
    ORCHESTRATION_SESSION_WORKERS_METHOD,
    { session },
    background
  )
  return new Set(
    workers.flatMap((worker) =>
      worker.host === 'local' && worker.chatSessionId ? [worker.chatSessionId] : []
    )
  )
}

async function readRun(bot: BotRef, run: string): Promise<Set<string>> {
  const { workers } = await callBotRpc<{ workers: RunWorker[] }>(
    bot,
    'orchestration.workerList',
    { run, includeRemote: false },
    background
  )
  const result = new Set<string>()
  for (const { runId, resource, server } of workers) {
    const id = sessionIdFromStructuredWorkerIncarnation(resource?.endpointIncarnation)
    if (!server && runId === run && resource?.worktreeId && id) {
      result.add(JSON.stringify([resource.worktreeId, id]))
    }
  }
  return result
}

async function load(
  key: string,
  read: () => Promise<Set<string>>,
  request: PendingRead
): Promise<void> {
  const { listeners, candidates } = request
  const release = await slots.acquire(0)
  let failure: ReadFailure | undefined
  try {
    if (!listeners.size) {
      return
    }
    // A worker joining mid-read may be newer than the host's snapshot.
    const requested = new Map(candidates)
    const workers = await read()
    const misses = history.peek(key)?.misses ?? new Map<string, string | null>()
    for (const [worker, taskId] of requested) {
      if (!workers.has(worker)) {
        misses.set(worker, taskId)
      }
    }
    history.set(key, { workers, misses })
  } catch (error) {
    const transient = isRecoverableRemoteRuntimeConnectionError(
      toRemoteRuntimeClientErrorLike(error)
    )
    const delay = retryDelaysMs[request.retries]
    if (transient && delay !== undefined && listeners.size) {
      request.retries++
      request.retryTimer = setTimeout(() => {
        request.retryTimer = undefined
        // Only retry rows still waiting after the other history source had a chance to match.
        request.listeners = new Map()
        candidates.clear()
        listeners.forEach((keys, scan) => scan(keys))
        void load(key, read, request)
      }, delay)
    } else {
      // Once retries run out, a later change can try again without polling an offline host.
      failure = { key, retryAt: transient ? Date.now() + 30_000 : Infinity }
    }
  } finally {
    if (request.retryTimer === undefined) {
      pending.delete(key)
    }
    release()
  }
  listeners.forEach((keys, scan) => scan(keys, failure))
}

// On older hosts, the workspace identifies which history to query. Only matching sessions belong to the Bot.
export function watchLegacyWorkerSessions(
  bot: BotRef,
  tree: BotChatTreeRead,
  refresh: () => void
): (() => void) | undefined {
  if (tree.workerSessionIds || bot.hostId === 'local' || isSharedBotHost(bot.hostId)) {
    return
  }
  const chats = new Map<string, BotChatTreeChat>()
  for (const chat of tree.chats) {
    if (!chat.run) {
      chats.set(chat.chatId, chat)
      if (chat.liveSessionId) {
        chats.set(chat.liveSessionId, chat)
      }
    }
  }
  if (!chats.size) {
    return
  }
  const matched = sessions.get(tree) ?? new Set<string>()
  sessions.set(tree, matched)
  const { projection } = useAppStore.getState().agentStatusByPaneKey
  const retryAfter = new Map<string, number>()
  const lookup = (
    key: string,
    pane: string,
    read: () => Promise<Set<string>>,
    candidate?: { worker: string; taskId: string | null }
  ): Set<string> | undefined => {
    const cached = history.get(key)
    if (
      cached &&
      (!candidate ||
        cached.workers.has(candidate.worker) ||
        cached.misses.get(candidate.worker) === candidate.taskId)
    ) {
      return cached.workers
    }
    const deadline = retryAfter.get(key)
    if (deadline !== undefined && Date.now() < deadline) {
      return new Set()
    }
    let request = pending.get(key)
    if (!request) {
      request = { listeners: new Map(), candidates: new Map(), retries: 0 }
      pending.set(key, request)
      void load(key, read, request)
    }
    if (candidate) {
      request.candidates.set(candidate.worker, candidate.taskId)
    }
    const keys = request.listeners.get(scan) ?? new Set<string>()
    keys.add(pane)
    request.listeners.set(scan, keys)
    // A failed Run read must not delay the parent chat lookup.
    return request.retries === 0 ? undefined : new Set()
  }
  let published = matched.size
  const scan: Scan = (keys, failure) => {
    if (failure) {
      retryAfter.set(failure.key, failure.retryAt)
    }
    const state = useAppStore.getState()
    const rows = projection.dashboardCountedRows()
    for (const key of keys ?? rows.keys()) {
      const workspace = rows.get(key)?.owner
      const id = chatPaneKeySessionId(key)
      const entry = projection.row(key)?.entry
      if (!workspace || !id || !entry || entry.orchestration || chats.has(id) || matched.has(id)) {
        continue
      }
      const worktree = selectWorkspaceByHostTarget(
        state,
        hostWorktreeTarget({ id: workspace, hostId: bot.hostId })
      )
      const origin = worktree && dashboardWorkerOrigin(state, worktree)
      if (
        origin &&
        chats.has(origin.creator) &&
        (!worktree?.botOwner || worktree.botOwner.botId === bot.id)
      ) {
        const taskId = entry.prompt ? getOrcaDispatchTaskId(entry.prompt) : null
        if (taskId === origin.taskId) {
          continue
        }
        const worker = JSON.stringify([workspace, id])
        const run = lookup(
          JSON.stringify(['run', bot.hostId, origin.runId]),
          key,
          () => readRun(bot, origin.runId),
          { worker, taskId }
        )
        if (!run) {
          continue
        }
        if (run.has(worker)) {
          matched.add(id)
          continue
        }
      }
      const chat = chats.get(tree.workspaceChats[workspace])
      if (chat && (chat.runningTotal || chat.finishedTotal)) {
        const version = JSON.stringify([
          botRefKey(bot),
          chat.chatId,
          chat.runningTotal,
          chat.finishedTotal,
          chat.running[0]?.dispatchId,
          chat.finished[0]?.dispatchId
        ])
        if (lookup(version, key, () => readSession(bot, chat.chatId))?.has(id)) {
          matched.add(id)
        }
      }
    }
    if (published !== matched.size) {
      published = matched.size
      refresh()
    }
  }
  scan(null)
  const stop = projection.subscribeChanges(scan)
  // A finished row can predate both the workspace record and its separately loaded lineage.
  const stopLineage = useAppStore.subscribeKeys(
    ['workspaceLineageByChildKey', 'worktreesByRepo', 'folderWorkspaces'],
    () => scan(null)
  )
  return () => {
    stop()
    stopLineage()
    pending.forEach(({ listeners, retryTimer }, key) => {
      listeners.delete(scan)
      if (!listeners.size && retryTimer !== undefined) {
        clearTimeout(retryTimer)
        pending.delete(key)
      }
    })
  }
}
