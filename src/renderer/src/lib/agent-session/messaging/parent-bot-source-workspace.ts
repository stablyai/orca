import type { BotChatTreeRead, BotChatTreeWorker } from '#shared/bots/chat-tree/bot-chat-tree'
import type { BotItemLinkView } from '#shared/bots/items/bot-items'
import { botWorkspaceHostKey } from '#shared/bots/workspaces/bot-workspace-chats'
import {
  canonicalExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  parseExecutionHostId,
  toRuntimeExecutionHostId,
  type ExecutionHostId
} from '#shared/execution-host/execution-host'
import type { Worktree } from '#shared/worktree/types'

/** The workspace notes come from; every host is as this computer names it. */
export type ParentBotSourceWorkspace = {
  worktreeId: string
  hostId: ExecutionHostId
  botHostId: ExecutionHostId
  /** Hosts whose known workspaces have this id, the source's own included. */
  knownHostIds?: readonly ExecutionHostId[]
}

type WorkspaceChatTree = Pick<BotChatTreeRead, 'chats' | 'workspaceChats' | 'workspaceChatsByHost'>

/** The Orca host that runs a workspace's Dispatches; an SSH workspace runs through its Orca host. */
export function workspaceOrcaHostId(
  row: Pick<Worktree, 'hostId' | 'runtimeOwnerEnvironmentId'> | null | undefined
): ExecutionHostId {
  const environmentId = row?.runtimeOwnerEnvironmentId?.trim()
  if (environmentId) {
    return toRuntimeExecutionHostId(environmentId)
  }
  const host = parseExecutionHostId(row?.hostId)
  return host?.kind === 'runtime' ? host.id : LOCAL_EXECUTION_HOST_ID
}

/** Null when the bot's host says only that the worker is on some other host. */
export function resolveChatTreeWorkerHostId(
  worker: Pick<BotChatTreeWorker, 'hostId' | 'host'>,
  botHostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
): ExecutionHostId | null {
  if (worker.hostId?.trim()) {
    const hostId = canonicalExecutionHostId(worker.hostId)
    return hostId === LOCAL_EXECUTION_HOST_ID ? botHostId : hostId
  }
  return worker.host === 'remote' ? null : botHostId
}

/** The bot's workers in the source workspace, never a same-id workspace's on another host. */
function sourceWorkspaceWorkers(
  source: ParentBotSourceWorkspace,
  chats: BotChatTreeRead['chats']
): { ambiguous: boolean; workers: { worker: BotChatTreeWorker; chatId: string }[] } {
  let ambiguous = source.knownHostIds?.some((hostId) => hostId !== source.hostId) ?? false
  const placed: { worker: BotChatTreeWorker; chatId: string; proven: boolean }[] = []
  for (const chat of chats) {
    for (const worker of [...chat.running, ...chat.finished]) {
      if (worker.worktreeId !== source.worktreeId) {
        continue
      }
      const hostId = resolveChatTreeWorkerHostId(worker, source.botHostId)
      if (hostId ? hostId !== source.hostId : source.hostId === source.botHostId) {
        ambiguous = true
      } else {
        placed.push({ worker, chatId: chat.chatId, proven: hostId !== null })
      }
    }
  }
  return { ambiguous, workers: placed.filter(({ proven }) => proven || !ambiguous) }
}

/** Whether a Dispatch link's worker runs in the source workspace on the source's host. */
export function createSourceDispatchLinkMatcher(
  source: ParentBotSourceWorkspace,
  chats: BotChatTreeRead['chats']
): (link: Extract<BotItemLinkView, { kind: 'dispatch' }>) => boolean {
  const dispatchIds = new Set(
    sourceWorkspaceWorkers(source, chats).workers.map(({ worker }) => worker.dispatchId)
  )
  return (link) => {
    if (link.worktreeId != null && link.worktreeId !== source.worktreeId) {
      return false
    }
    const linkHostId = link.hostEnvironmentId
      ? toRuntimeExecutionHostId(link.hostEnvironmentId)
      : link.host
        ? null
        : source.botHostId
    if (link.worktreeId != null && linkHostId) {
      return linkHostId === source.hostId
    }
    return dispatchIds.has(link.ref) || (link.latest !== null && dispatchIds.has(link.latest))
  }
}

/** The chat the source workspace sits under; undefined rather than a guess between same-id workspaces. */
export function sourceWorkspaceChatId(
  source: ParentBotSourceWorkspace,
  tree: WorkspaceChatTree
): string | undefined {
  if (tree.workspaceChatsByHost) {
    // The bot's host calls itself `local`, and has no name this computer knows for this computer.
    if (source.hostId === source.botHostId) {
      return tree.workspaceChatsByHost[
        botWorkspaceHostKey(LOCAL_EXECUTION_HOST_ID, source.worktreeId)
      ]
    }
    return source.hostId === LOCAL_EXECUTION_HOST_ID
      ? undefined
      : tree.workspaceChatsByHost[botWorkspaceHostKey(source.hostId, source.worktreeId)]
  }
  const { ambiguous, workers } = sourceWorkspaceWorkers(source, tree.chats)
  if (!ambiguous) {
    return tree.workspaceChats[source.worktreeId]
  }
  const startedOrSettled = (worker: BotChatTreeWorker): number =>
    worker.settledAt ?? worker.startedAt
  return workers
    .filter(({ worker }) => worker.dispatchId)
    .sort((a, b) => startedOrSettled(b.worker) - startedOrSettled(a.worker))[0]?.chatId
}
