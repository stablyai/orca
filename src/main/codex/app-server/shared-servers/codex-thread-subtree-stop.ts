import { mapSettledWithConcurrency } from '#shared/concurrency/map-with-concurrency'
import { codexSubagentPathLabel } from '#shared/agent-hook-listener/providers/codex/codex-agent-path'
import type {
  CodexAppServerConnection,
  CodexThreadSpawnSource,
  CodexThreadSpawnSources
} from '../codex-app-server-connection-types'
import { isCodexAppServerUnsupportedError } from '../codex-app-server-session'
import { readRecord } from '../codex-item-field-readers'
import { readCodexTurnStatus } from '../codex-structured-thread-facts'
import { unsubscribeCodexThreads } from './codex-shared-server-chat-workload'
import { codexSubagentParentThreadId } from './codex-shared-server-frames'
import {
  CODEX_SHARED_METADATA_READS,
  listCodexLoadedThreads
} from './codex-shared-server-open-work'

type Reads = Pick<CodexAppServerConnection, 'request'>

/** Caps unloaded-ancestor hops so cyclic or malformed metadata cannot loop forever. */
const MAX_ANCESTOR_HOPS = 16

type SubtreeSearchInput = {
  reads: Reads
  roots: Iterable<string>
  timeoutMs: number
  spawnSources?: CodexThreadSpawnSources
  isHeldByOther?: (threadId: string) => boolean
}

type CodexLoadedSubtreeResult = {
  /** False when the loaded list or a still-loaded thread's spawn-source read failed. */
  ok: boolean
  loaded: Set<string>
  subtree: Set<string>
  loadedSubtree: string[]
}

function parseSpawnSource(result: unknown): CodexThreadSpawnSource {
  const parentThreadId = codexSubagentParentThreadId(result)
  if (!parentThreadId) {
    return null
  }
  const thread = readRecord(readRecord(result).thread)
  const spawn = readRecord(readRecord(readRecord(thread.source).subAgent).thread_spawn)
  const path = typeof spawn.agent_path === 'string' ? spawn.agent_path : null
  const nickname = typeof thread.agentNickname === 'string' ? thread.agentNickname : null
  return { parentThreadId, label: codexSubagentPathLabel(path) ?? nickname }
}

/** Follows threads to the ones that spawned them, and keeps those whose source must be read first. */
class CodexSpawnParentSearch {
  readonly parentByThread = new Map<string, string>()
  private unread: string[] = []
  private readonly visited: Set<string>

  constructor(
    subtree: ReadonlySet<string>,
    private readonly input: Pick<SubtreeSearchInput, 'spawnSources' | 'isHeldByOther'>
  ) {
    this.visited = new Set(subtree)
  }

  get hasUnread(): boolean {
    return this.unread.length > 0
  }

  takeUnread(): string[] {
    const { unread } = this
    this.unread = []
    return unread
  }

  /** Climbs known sources until a visited, foreign, root or unread thread. */
  climb(startId: string): void {
    let threadId: string | undefined = startId
    while (threadId) {
      if (this.visited.has(threadId) || this.input.isHeldByOther?.(threadId)) {
        return
      }
      this.visited.add(threadId)
      const cached: CodexThreadSpawnSource | undefined = this.input.spawnSources?.get(threadId)
      if (cached === undefined) {
        this.unread.push(threadId)
        return
      }
      if (!cached?.parentThreadId) {
        return
      }
      this.parentByThread.set(threadId, cached.parentThreadId)
      threadId = cached.parentThreadId
    }
  }
}

/** Adds every thread spawned, directly or through others, by a thread already in `subtree`. */
function addDescendants(subtree: Set<string>, parentByThread: ReadonlyMap<string, string>): void {
  const childrenByParent = new Map<string, string[]>()
  for (const [threadId, parentThreadId] of parentByThread) {
    let children = childrenByParent.get(parentThreadId)
    if (!children) {
      children = []
      childrenByParent.set(parentThreadId, children)
    }
    children.push(threadId)
  }
  const queue = [...subtree]
  for (let index = 0; index < queue.length; index += 1) {
    const children = childrenByParent.get(queue[index])
    if (!children) {
      continue
    }
    for (const childId of children) {
      if (!subtree.has(childId)) {
        subtree.add(childId)
        queue.push(childId)
      }
    }
  }
}

/**
 * Finds every loaded thread in a chat's subagent tree via `thread/loaded/list` plus transitive
 * parent spawn links (including unloaded intermediate ancestors via `thread/read` /
 * `CodexThreadSpawnSources`), bounded to four concurrent reads under one phase deadline.
 */
export async function discoverCodexLoadedSubtree(
  input: SubtreeSearchInput
): Promise<CodexLoadedSubtreeResult> {
  const subtree = new Set<string>()
  for (const root of input.roots) {
    if (root && !input.isHeldByOther?.(root)) {
      subtree.add(root)
    }
  }
  let loaded: Set<string>
  try {
    loaded = await listCodexLoadedThreads(input.reads)
  } catch (error) {
    if (isCodexAppServerUnsupportedError(error)) {
      return { ok: false, loaded: new Set(subtree), subtree, loadedSubtree: [...subtree] }
    }
    return { ok: false, loaded: new Set(), subtree, loadedSubtree: [] }
  }
  const search = new CodexSpawnParentSearch(subtree, input)
  const failedLoaded: string[] = []
  let failedAncestor = false
  const deadline = Date.now() + input.timeoutMs * 2

  const readOne = async (threadId: string): Promise<CodexThreadSpawnSource | undefined> => {
    const remainingMs = deadline - Date.now()
    if (remainingMs <= 0) {
      return undefined
    }
    const load = (budgetMs: number) =>
      input.reads
        .request(
          'thread/read',
          { threadId, includeTurns: false },
          { timeoutMs: Math.min(input.timeoutMs, budgetMs) }
        )
        .then(parseSpawnSource)
    return input.spawnSources
      ? input.spawnSources.read(threadId, deadline, load)
      : load(remainingMs).catch(() => undefined)
  }

  for (const threadId of loaded) {
    search.climb(threadId)
  }

  for (let hop = 0; hop <= MAX_ANCESTOR_HOPS && search.hasUnread; hop += 1) {
    const batch = search.takeUnread()
    const discoveredParents: string[] = []
    await mapSettledWithConcurrency(batch, CODEX_SHARED_METADATA_READS, async (threadId) => {
      const source = await readOne(threadId)
      if (source === undefined) {
        if (loaded.has(threadId)) {
          failedLoaded.push(threadId)
        } else {
          failedAncestor = true
        }
      } else if (source?.parentThreadId) {
        search.parentByThread.set(threadId, source.parentThreadId)
        discoveredParents.push(source.parentThreadId)
      }
    })
    for (const parentId of discoveredParents) {
      search.climb(parentId)
    }
  }

  // Ancestors left unread after hitting MAX_ANCESTOR_HOPS leave ownership unproven.
  let ok = !failedAncestor && !search.hasUnread
  if (ok && failedLoaded.length > 0) {
    // A thread that unloaded while we read it is gone; one still loaded leaves ownership unknown.
    const after = await listCodexLoadedThreads(input.reads).catch(() => null)
    ok = after !== null && failedLoaded.every((threadId) => !after.has(threadId))
  }
  addDescendants(subtree, search.parentByThread)
  const loadedSubtree = [...subtree].filter((threadId) => loaded.has(threadId))
  return { ok, loaded, subtree, loadedSubtree }
}

/** Reads each loaded thread's latest in-progress turn ID, bounded to four concurrent reads. */
async function readRunningTurns(
  reads: Reads,
  threads: readonly string[],
  timeoutMs: number
): Promise<{ threadId: string; turnId: string }[]> {
  const running: { threadId: string; turnId: string }[] = []
  await mapSettledWithConcurrency(threads, CODEX_SHARED_METADATA_READS, async (threadId) => {
    const page = readRecord(
      await reads.request(
        'thread/turns/list',
        { threadId, sortDirection: 'desc', limit: 1 },
        { timeoutMs }
      )
    )
    const turn = readRecord(Array.isArray(page.data) ? page.data[0] : null)
    if (typeof turn.id === 'string' && readCodexTurnStatus(turn) === 'inProgress') {
      running.push({ threadId, turnId: turn.id })
    }
  })
  return running
}

/**
 * Dedicated app-server delete preparation: interrupts every running turn across the chat's loaded
 * subtree (with one post-interrupt re-check for mailbox-triggered follow-up turns) and unsubscribes
 * each loaded thread without archiving or deleting in Codex.
 */
export async function stopCodexDedicatedSubtree(input: {
  connection: Pick<CodexAppServerConnection, 'request' | 'closed'>
  rootThreadIds: readonly string[]
  timeoutMs: number
}): Promise<void> {
  if (input.connection.closed || input.rootThreadIds.length === 0) {
    return
  }
  const options = { timeoutMs: input.timeoutMs }
  const first = await discoverCodexLoadedSubtree({
    reads: input.connection,
    roots: input.rootThreadIds,
    timeoutMs: input.timeoutMs
  })
  let loadedSubtree = first.loadedSubtree
  if (loadedSubtree.length === 0) {
    return
  }
  const interrupted = new Set<string>()
  for (let pass = 0; pass < 2; pass += 1) {
    if (input.connection.closed) {
      return
    }
    const turns = await readRunningTurns(input.connection, loadedSubtree, input.timeoutMs)
    const running = turns.filter(({ turnId }) => !interrupted.has(turnId))
    if (running.length === 0) {
      break
    }
    await mapSettledWithConcurrency(
      running,
      CODEX_SHARED_METADATA_READS,
      async ({ threadId, turnId }) => {
        interrupted.add(turnId)
        await input.connection.request('turn/interrupt', { threadId, turnId }, options)
      }
    )
    if (pass === 0 && !input.connection.closed) {
      const rechecked = await discoverCodexLoadedSubtree({
        reads: input.connection,
        roots: first.subtree,
        timeoutMs: input.timeoutMs
      })
      if (rechecked.loadedSubtree.length > 0) {
        loadedSubtree = rechecked.loadedSubtree
      }
    }
  }
  if (!input.connection.closed) {
    await unsubscribeCodexThreads(input.connection, loadedSubtree, input.timeoutMs).catch(() => {})
  }
}
