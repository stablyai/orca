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
import { hostWorktreeTarget } from '../../../../../shared/worktree/host-qualified-identity'
import { dashboardWorkerOrigin } from './dashboard-worker-origin'

type RunWorker = {
  runId: string
  server?: string
  resource: { worktreeId: string | null; endpointIncarnation: string | null } | null
}
type Scan = (keys: ReadonlySet<string> | null, failed?: string) => void
const slots = new PrioritySemaphore(2)
const pending = new Map<string, Map<Scan, Set<string>>>()
const history = new BoundedMap<string, Set<string>>({ maxEntries: 256 })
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
  listeners: Map<Scan, Set<string>>
): Promise<void> {
  const release = await slots.acquire(0)
  let failed: string | undefined
  try {
    if (!listeners.size) {
      return
    }
    history.set(key, await read())
  } catch {
    // A host missing one of the two reads may still answer the other.
    failed = key
  } finally {
    pending.delete(key)
    release()
  }
  listeners.forEach((keys, scan) => scan(keys, failed))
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
  const failures = new Set<string>()
  const lookup = (
    key: string,
    pane: string,
    read: () => Promise<Set<string>>
  ): Set<string> | undefined => {
    const cached = history.get(key)
    if (cached || failures.has(key)) {
      return cached ?? new Set()
    }
    let listeners = pending.get(key)
    if (!listeners) {
      listeners = new Map()
      pending.set(key, listeners)
      void load(key, read, listeners)
    }
    const keys = listeners.get(scan) ?? new Set<string>()
    keys.add(pane)
    listeners.set(scan, keys)
    return undefined
  }
  let published = matched.size
  const scan: Scan = (keys, failed) => {
    if (failed) {
      failures.add(failed)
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
        if (entry.prompt && getOrcaDispatchTaskId(entry.prompt) === origin.taskId) {
          continue
        }
        const run = lookup(JSON.stringify(['run', bot.hostId, origin.runId]), key, () =>
          readRun(bot, origin.runId)
        )
        if (!run) {
          continue
        }
        if (run.has(JSON.stringify([workspace, id]))) {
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
  return () => {
    stop()
    pending.forEach((listeners) => listeners.delete(scan))
  }
}
