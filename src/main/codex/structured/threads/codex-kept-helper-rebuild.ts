import type {
  CodexAppServerConnection,
  CodexThreadSpawnSource
} from '../../app-server/codex-app-server-connection-types'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalProducerLinkage
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import type { CodexHistoryHelper } from '../../history/journal-views/codex-history-helper-import'
import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { codexTurnLifecycleIdentity } from '../journal/codex-structured-journal-translation-turns'
import type { CodexThreadItem } from '../items/codex-thread-item-identity'
import { readReceiverThreadIds } from '../items/codex-collab-agent-tool-call'
import {
  loadedThreadIds,
  MAX_SNAPSHOT_THREADS,
  readBounded,
  readSource,
  SOFT_READ_TIMEOUT_MS
} from './codex-kept-loaded-threads'
import { parentsFirst, spawnOf } from './codex-kept-spawns'
import { codexChatTurnAt } from './codex-chat-turn-at'
import type { KeptCodexSpawn, KeptCodexTurn } from './codex-kept-turn-ordinals'
import { readKeptThread } from './codex-kept-snapshot'
import { seedKeptTurn } from './codex-kept-turn-seeding'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'

/** Metadata reads of loaded threads in flight; the server's own limit (four) still holds them. */
const LOADED_SOURCE_CONCURRENCY = 8
/** The loaded threads' metadata phase: past it no read starts. */
const LOADED_SOURCE_BUDGET_MS = 5_000
/** Helper catch-ups start only within this of the first; later ones are still claimed. */
const REBUILD_BUDGET_MS = 15_000

type Connection = Pick<CodexAppServerConnection, 'request' | 'relay'>
type SpawnSource = NonNullable<CodexThreadSpawnSource>

/** One helper's rebuild: the chat's own catch-up, run on its thread. False: it was skipped. */
export type CodexHelperCatchUp = (
  threadId: string,
  helper: CodexHistoryHelper,
  onSpawn: (childThreadId: string, turnId: string, item: CodexThreadItem) => void,
  /** Every turn its history lists, so its own children leave those out. */
  onTurnIds: (turnIds: readonly string[]) => void,
  /** Remaining rebuild budget in milliseconds for this helper's catch-up. */
  timeoutMs: number
) => Promise<boolean>

/**
 * A kept chat's helpers on a shared server, rebuilt from Codex's history as its own thread is.
 * Which: those its imported turns spawned, those the snapshot followed (saved running rows), those
 * whose saved card still reads working, and loaded threads whose metadata names a parent in the
 * chat's tree; at most the snapshot's cap. Each is claimed for the chat (its later frames reach it)
 * and caught up, parents before children. A helper's parent is the one whose imported spawn names
 * it, else its saved card's or its metadata's; the chat's agent only when nothing names another.
 * Returns the helpers claimed, and the spawns that register them, parents first.
 */
export async function rebuildKeptCodexHelpers(input: {
  connection: Connection
  sessionId: string
  primaryThreadId: string
  /** Spawns the chat's own catch-up imported, by the child each names. */
  spawned: ReadonlyMap<string, KeptCodexSpawn>
  /** Children the snapshot followed, each under the parent its metadata named (or a guess). */
  followed: readonly KeptCodexSpawn[]
  /** Subagents whose saved card reads working, by saved parent (null: the chat's agent). */
  working: ReadonlyMap<string, string | null>
  /** The chat ever ran a subagent, so a loaded thread may be one only its metadata names. */
  hadHelpers?: boolean
  /** The turns the chat's own history lists: a helper spawned with its context lists them too. */
  primaryTurnIds?: readonly string[]
  /** When each of the chat's turns started (seconds), by Codex. */
  primaryTurnStarts?: ReadonlyMap<string, number>
  executions?: Pick<CodexSubagentExecutions, 'label' | 'turnOrdinal'>
  catchUp: CodexHelperCatchUp
  signal?: AbortSignal
  rebuildBudgetMs?: number
  onError: (threadId: string, error: unknown) => void
}): Promise<{ helpers: string[]; spawns: KeptCodexSpawn[]; unrebuilt: ReadonlySet<string> }> {
  const primary = input.primaryThreadId
  const tree = new Set([primary])
  /** Parents a spawn item named: they win over any other source. */
  const spawns = new Map<string, KeptCodexSpawn>()
  const parentOf = new Map<string, string>()
  const labels = new Map<string, string | null>()
  const named: string[] = []
  const guessed: string[] = []
  /** Owned by another chat here: never this chat's helper. */
  const refused = new Set<string>()
  /** Filed under the chat's agent only for want of a better parent (the snapshot's fallback). */
  const weak = new Set<string>()
  const add = (child: string, parent: string, spawn?: KeptCodexSpawn) => {
    // Past the cap a helper can't be rebuilt, so nothing of it is kept either.
    const full = !tree.has(child) && tree.size >= MAX_SNAPSHOT_THREADS
    if (child === primary || refused.has(child) || full) {
      return
    }
    if (spawn && !spawns.has(child)) {
      spawns.set(child, spawn)
      parentOf.set(child, parent)
      weak.delete(child)
    } else if (!parentOf.has(child)) {
      parentOf.set(child, parent)
    }
    if (!tree.has(child) && tree.size < MAX_SNAPSHOT_THREADS) {
      tree.add(child)
      if (spawn) {
        named.push(child)
      } else {
        guessed.push(child)
      }
    }
  }
  const spawnItem = (parent: string) => (child: string, turnId: string, item: CodexThreadItem) =>
    add(child, parent, { threadId: parent, turnId, item })
  for (const [child, spawn] of input.spawned) {
    add(child, spawn.threadId, spawn)
  }
  /** Each thread's turns as its history lists them (a child spawned with its context repeats them). */
  const turnIdsOf = new Map<string, ReadonlySet<string>>(
    input.primaryTurnIds ? [[primary, new Set(input.primaryTurnIds)]] : []
  )
  const relay = input.connection.relay
  const rebuildUntil = Date.now() + (input.rebuildBudgetMs ?? REBUILD_BUDGET_MS)
  const rebuilt: string[] = []
  /** Claimed but not caught up (past the budget, or its catch-up failed or was skipped). */
  const unrebuilt = new Set<string>()
  const rebuild = async (threadId: string) => {
    if (input.signal?.aborted) {
      return
    }
    // Another chat's helper stays with it; a closing chat claims none.
    if (relay?.claimHelper?.(threadId) === false) {
      tree.delete(threadId)
      refused.add(threadId)
      return
    }
    rebuilt.push(threadId)
    const remainingMs = rebuildUntil - Date.now()
    if (remainingMs <= 0) {
      unrebuilt.add(threadId)
      return
    }
    const inherited = turnIdsOf.get(parentOf.get(threadId) ?? primary)
    // Without its parent's turns, copied context would import as its own: the snapshot settles it.
    if (!inherited) {
      unrebuilt.add(threadId)
      return
    }
    const helper: CodexHistoryHelper = {
      turnScope: (startedAt) => turnScope(chatTurnAt(startedAt) ?? spawnTurn(threadId)),
      linkage: (turnId) => helperLinkage(threadId, turnId),
      inherited
    }
    const own = (ids: readonly string[]) =>
      turnIdsOf.set(threadId, new Set([...inherited, ...ids]))
    const caughtUp = await input
      .catchUp(threadId, helper, spawnItem(threadId), own, remainingMs)
      .catch((error: unknown) => {
        input.onError(threadId, error)
        return false
      })
    if (!caughtUp) {
      unrebuilt.add(threadId)
    }
  }
  const helperLinkage = (threadId: string, turnId: string): AgentJournalProducerLinkage => {
    const parent = parentOf.get(threadId)
    const attempt = input.executions?.turnOrdinal(threadId, turnId) ?? null
    return {
      agentId: threadId,
      ...(parent !== undefined && parent !== primary ? { parentAgentId: parent } : {}),
      producerKind: 'agent',
      ...(attempt !== null && attempt > 1 ? { attempt } : {})
    }
  }
  /** Live, a helper's rows sit in the chat's turn running when they came. */
  const chatTurnAt = codexChatTurnAt(input.primaryTurnStarts)
  /** Without times: the chat's turn its root ancestor was spawned in. */
  const spawnTurn = (threadId: string): string | undefined => {
    let at = threadId
    for (let hops = 0; hops < MAX_SNAPSHOT_THREADS && parentOf.get(at) !== primary; hops++) {
      const parent = parentOf.get(at)
      if (parent === undefined) {
        return undefined
      }
      at = parent
    }
    return spawns.get(at)?.turnId
  }
  const turnScope = (turnId: string | undefined): AgentJournalTurnScope =>
    turnId
      ? {
          kind: 'turn',
          turnItemId: agentJournalItemKey(codexTurnLifecycleIdentity(input.sessionId, turnId))
        }
      : AGENT_JOURNAL_THREAD_SCOPE
  /**
   * A guessed helper goes after any guessed parent of its own, so its rows name that parent; one
   * the snapshot filed under the chat's agent for want of a better parent goes after the rest, as
   * their histories may name its real parent first (a spawn found meanwhile corrects its parent).
   */
  const nextGuess = (): string | undefined => {
    const pending = new Set(guessed)
    const ready = (child: string) => !pending.has(parentOf.get(child) ?? '')
    const strong = guessed.findIndex((child) => ready(child) && !weak.has(child))
    const at = strong !== -1 ? strong : guessed.findIndex(ready)
    return guessed.splice(Math.max(0, at), 1)[0]
  }
  // Breadth-first: a spawn found in a helper's history queues its child behind its parent.
  const drain = async () => {
    for (
      let next = named.shift() ?? nextGuess();
      next && !input.signal?.aborted;
      next = named.shift() ?? nextGuess()
    ) {
      await rebuild(next)
    }
  }
  await drain()
  for (const { threadId: parent, item } of input.followed) {
    for (const child of readReceiverThreadIds(item)) {
      // A snapshot's guess of the chat's agent never beats a parent a saved card names.
      const saved = input.working.get(child)
      if (parent === primary && !saved && !parentOf.has(child)) {
        weak.add(child)
      }
      add(child, parent === primary && saved ? saved : parent)
    }
  }
  for (const [child, parent] of input.working) {
    add(child, parent ?? primary)
  }
  await drain()
  // Loaded threads nothing named: one whose metadata names a parent in the tree is its helper.
  // Only a chat with helpers has any, and only while the cap leaves room for them.
  const room =
    !input.signal?.aborted &&
    (tree.size > 1 || input.hadHelpers === true) &&
    tree.size < MAX_SNAPSHOT_THREADS
  const sources = room
    ? await loadedSources(input.connection, tree, input.onError, input.signal)
    : new Map<string, SpawnSource>()
  for (let found = true; found && !input.signal?.aborted;) {
    found = false
    for (const [threadId, source] of sources) {
      if (tree.has(source.parentThreadId)) {
        sources.delete(threadId)
        labels.set(threadId, source.label)
        add(threadId, source.parentThreadId)
        found = true
      }
    }
    await drain()
  }
  const registered = rebuilt.map(
    (child) =>
      spawns.get(child) ??
      spawnOf(
        parentOf.get(child) ?? primary,
        child,
        labels.get(child) ?? input.executions?.label(child) ?? null
      )
  )
  return { helpers: rebuilt, spawns: parentsFirst(registered, primary), unrebuilt }
}

/** Loaded spawned threads no chat here owns and the tree doesn't hold, by their metadata; each
 *  thread's is read once per server, as it never changes. */
async function loadedSources(
  connection: Connection,
  tree: ReadonlySet<string>,
  onError: (threadId: string, error: unknown) => void,
  signal?: AbortSignal
): Promise<Map<string, SpawnSource>> {
  if (signal?.aborted) {
    return new Map()
  }
  const ids = await loadedThreadIds(connection, SOFT_READ_TIMEOUT_MS).catch((error: unknown) => {
    onError('', error)
    return []
  })
  if (signal?.aborted) {
    return new Map()
  }
  const known = connection.relay?.spawnSources
  const sources = new Map<string, SpawnSource>()
  const unread: string[] = []
  for (const id of ids) {
    if (tree.has(id) || connection.relay?.heldByOther?.(id) === true) {
      continue
    }
    const source = known?.get(id)
    if (source === undefined) {
      unread.push(id)
    } else if (source) {
      sources.set(id, source)
    }
  }
  // Newest first (ids are time-ordered): a helper of this reopen's chat is likeliest among them.
  unread.sort((a, b) => (a < b ? 1 : a > b ? -1 : 0))
  const deadline = Date.now() + LOADED_SOURCE_BUDGET_MS
  const read = await readBounded(
    unread,
    LOADED_SOURCE_CONCURRENCY,
    deadline,
    (id, ms) => {
      const load = (remainingMs: number) =>
        readSource(connection, id, Math.min(SOFT_READ_TIMEOUT_MS, remainingMs)).then(
          (child): CodexThreadSpawnSource =>
            child.spawned && child.parentThreadId
              ? { parentThreadId: child.parentThreadId, label: child.label }
              : null
        )
      // Another chat reopening at once may be reading it already: that read is shared.
      return known ? known.read(id, deadline, load) : load(ms).catch(() => undefined)
    },
    signal
  )
  read.forEach((source, at) => {
    if (source) {
      sources.set(unread[at]!, source)
    }
  })
  return sources
}

/** Latest-turn reads of rebuilt helpers the snapshot didn't follow, a few at once. */
const HELPER_TURN_CONCURRENCY = 4
const HELPER_TURN_BUDGET_MS = 10_000

/**
 * Rebuilt helpers the snapshot didn't read get their latest turn read and seeded as it seeds its
 * own (live messages keep their numbering, running commands their rows), so the work restated from
 * them reads as the snapshot's does.
 */
export async function readKeptCodexHelperTurns(input: {
  connection: Pick<CodexAppServerConnection, 'request'>
  translator: Pick<
    CodexJournalTranslator,
    'seedKeptTurns' | 'seedTurnOrdinals' | 'seedRunningItems'
  >
  threadIds: readonly string[]
  timeoutMs: number
  signal?: AbortSignal
  onError: (threadId: string, error: unknown) => void
}): Promise<KeptCodexTurn[]> {
  if (input.signal?.aborted) {
    return []
  }
  const deadline = Date.now() + HELPER_TURN_BUDGET_MS
  const reads = await readBounded(
    input.threadIds,
    HELPER_TURN_CONCURRENCY,
    deadline,
    (threadId, ms) =>
      readKeptThread({
        connection: input.connection,
        translator: input.translator,
        threadId,
        primary: false,
        source: null,
        timeoutMs: Math.min(input.timeoutMs, ms),
        onError: input.onError
      }),
    input.signal
  )
  return reads.flatMap((read) => {
    if (!read?.turn) {
      return []
    }
    seedKeptTurn(input.translator, read.turn)
    return [read.turn]
  })
}
