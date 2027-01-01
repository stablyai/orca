import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { CodexAppServerFrameSizeError } from '../../app-server/codex-app-server-frame-size-error'
import { readCodexTurnStatus } from '../../app-server/codex-structured-thread-facts'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { codexErrorWithoutAddress } from '../journal/codex-error-provider-address'
import { codexTurnOutcome } from '../journal/codex-structured-journal-translation-turns'
import { readOversizedPrimaryTurn } from './codex-kept-turn-pages'
import type { SavedCodexRows } from './codex-kept-saved-items'
import {
  loadedChildren,
  loadedThreadIds,
  MAX_SNAPSHOT_THREADS,
  readBounded,
  readSource,
  SKIPPED_READ_GRACE_MS,
  SOFT_READ_TIMEOUT_MS,
  type ChildSource
} from './codex-kept-loaded-threads'
import { parentsFirst, spawnOf } from './codex-kept-spawns'
import type { CodexJournalTranslator } from '../journal/codex-structured-journal-contracts'
import { savedTurnTiming, seedKeptTurn, type SavedTurnTiming } from './codex-kept-turn-seeding'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import {
  CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE,
  readReceiverThreadIds
} from '../items/codex-collab-agent-tool-call'
import {
  keptCodexThreadIds,
  openSavedCodexCommands,
  savedRunningCodexRows,
  seedCarriedKeptCodexCommands,
  seedKeptCodexCommandOutput,
  type KeptCodexSpawn,
  type KeptCodexTurn
} from './codex-kept-turn-ordinals'
import { KeptProviderRelayUnreachableError } from '../../../provider-relay/provider-relay-kept-rebind'
import { AgentSessionStartFailure } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import {
  agentSessionFailureFact,
  providerDiagnostic
} from '#shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'

const PRIMARY_RETRY_MS = 500
const LIST_TURNS = 'thread/turns/list'
const LOADED_TURN_TIMEOUT_MS = 10_000
const SKIPPED_READ_CONCURRENCY = 8
const KEPT_UNREACHABLE_DETAIL =
  "Orca couldn't reconnect to this chat's agent, which is still running. Send again to reconnect."

type Connection = Pick<CodexAppServerConnection, 'request' | 'relay'>

/** What a kept agent says of itself at reattach: each thread's turns and its children. */
export type KeptCodexSnapshot = {
  turns: KeptCodexTurn[]
  spawns: KeptCodexSpawn[]
  /** Commands open on a shared server, from the chat's saved running rows ([threadId, itemId]). */
  open?: string[][]
  /** Gives helpers the reopen couldn't rebuild their ended turns from this snapshot. */
  settleUnrebuilt?: () => void
}

type ThreadRead = { turn: KeptCodexTurn | null; source: ChildSource | null }

/** Only the chat's own read is required. Any other that fails is logged and left out. */
export async function readKeptThread(input: {
  connection: Connection
  translator: Pick<CodexJournalTranslator, 'seedKeptTurns'>
  threadId: string
  primary: boolean
  /** Already read (an idle loaded child's); otherwise read beside its turn. */
  source?: ChildSource | null
  savedTurn?: SavedTurnTiming
  savedRunning?: ReadonlySet<string>
  savedRows?: SavedCodexRows
  savedHelpers?: ReadonlySet<string>
  timeoutMs: number
  signal?: AbortSignal
  onError: (threadId: string, error: unknown) => void
}): Promise<ThreadRead> {
  const { connection, threadId, timeoutMs } = input
  const soft = <T>(read: Promise<T>, fallback: T): Promise<T> =>
    read.catch((error: unknown) => {
      input.onError(threadId, error)
      return fallback
    })
  const latest = (ms: number) =>
    connection
      .request(
        LIST_TURNS,
        { threadId, sortDirection: 'desc', limit: 1, itemsView: 'full' },
        { timeoutMs: ms }
      )
      .then((page) => {
        const data = readRecord(page).data
        return readRecord(Array.isArray(data) ? data[0] : null)
      })
  let paged = false
  const primary = async () => {
    const retryMs = Math.min(timeoutMs, SOFT_READ_TIMEOUT_MS)
    const deadline = Date.now() + timeoutMs + retryMs
    for (let attempt = 0; ; attempt++) {
      input.signal?.throwIfAborted()
      try {
        return await latest(attempt === 0 ? timeoutMs : retryMs)
      } catch (error) {
        if (error instanceof CodexAppServerFrameSizeError && error.method === LIST_TURNS) {
          paged = true
          return readOversizedPrimaryTurn(input, deadline)
        }
        if (attempt > 0) {
          throw error
        }
        input.onError(threadId, error)
        await new Promise((resolve) => setTimeout(resolve, PRIMARY_RETRY_MS))
      }
    }
  }
  const [turn, source] = await Promise.all([
    input.primary ? primary() : soft(latest(timeoutMs), {}),
    input.primary || input.source !== undefined
      ? (input.source ?? null)
      : soft(readSource(connection, threadId, timeoutMs), null)
  ])
  input.signal?.throwIfAborted()
  if (typeof turn.id !== 'string') {
    return { turn: null, source }
  }
  const status = readCodexTurnStatus(turn)
  const running = status === 'inProgress'
  const at = (field: string) => (typeof turn[field] === 'number' ? turn[field] : null)
  const items = (Array.isArray(turn.items) ? turn.items : []).flatMap(
    (value) => readCodexThreadItem(value) ?? []
  )
  const { savedOutcome, ...saved } = (await input.savedTurn?.(turn.id, items.length === 0)) ?? {}
  input.signal?.throwIfAborted()
  // Shared servers don't replay completions. A snapshot alone can't settle missing replies or tool results.
  if (paged && connection.relay?.rebuilt) {
    const savedRunning = input.savedRunning
    if (
      !savedRunning ||
      (!running && savedOutcome !== codexTurnOutcome(status)) ||
      items.some(
        (item) => item.status !== 'inProgress' && savedRunning.has(`${threadId}\u0000${item.id}`)
      )
    ) {
      throw new Error('Missing saved completion in oversized Codex turn')
    }
  }
  const codexStart = at('startedAt')
  input.translator.seedKeptTurns(threadId, [
    {
      id: turn.id,
      running,
      // Codex's own start (seconds) when the saved row has none, so the end still reads its time.
      ...(input.savedTurn && codexStart !== null ? { startedAt: codexStart * 1000 } : {}),
      ...saved
    }
  ])
  return {
    turn: {
      threadId,
      turnId: turn.id,
      status,
      items,
      startedAt: at('startedAt'),
      completedAt: at('completedAt'),
      ...(turn.error != null ? { error: codexErrorWithoutAddress(turn.error) } : {})
    },
    source
  }
}

/**
 * The terminal daemon's model for a kept agent: before its replay, the app learns the live state
 * from the agent itself — the chat's thread and every other thread its app-server has loaded (its
 * agents), plus any the daemon carried or a latest turn spawned. Threads are read in parallel waves.
 * The translator is seeded with each thread's turns (a replayed start of a finished one writes
 * nothing) and numbering; the caller registers the children and restates the running work.
 */
async function readKeptCodexSnapshot(input: {
  connection: Connection
  translator: Pick<
    CodexJournalTranslator,
    'seedTurnOrdinals' | 'seedRunningItems' | 'seedKeptTurns'
  >
  threadId: string
  carriedThreadIds?: readonly string[]
  /** The app-server runs for this chat alone (never a shared one). */
  ownServer: boolean
  savedTurn?: SavedTurnTiming
  savedRunning?: ReadonlySet<string>
  savedRows?: SavedCodexRows
  savedHelpers?: ReadonlySet<string>
  timeoutMs: number
  signal?: AbortSignal
  onError: (threadId: string, error: unknown) => void
}): Promise<KeptCodexSnapshot> {
  const seen = new Set<string>()
  const turns: KeptCodexTurn[] = []
  const spawns: KeptCodexSpawn[] = []
  /** Children whose parent couldn't be read: placed under the chat only if no read turn spawned them. */
  const unparented: string[] = []
  // Only a chat's own app-server's loaded threads are all its agents; a shared one holds others'.
  // Asked beside the first reads; what it adds comes last, after every child something named.
  const loading = input.ownServer
    ? loadedThreadIds(input.connection, SOFT_READ_TIMEOUT_MS, input.signal).catch(
        (error: unknown) => {
          input.onError(input.threadId, error)
          return []
        }
      )
    : Promise.resolve([])
  const readWave = async (
    wave: { threadId: string; source?: ChildSource | null }[],
    timeoutMs = input.timeoutMs
  ) => {
    input.signal?.throwIfAborted()
    // Once per thread: the chat's own can be named twice (directly and by carried root work).
    const inWave = new Set<string>()
    const fresh = wave.filter(({ threadId }) => {
      if (seen.has(threadId) || inWave.has(threadId)) {
        return false
      }
      inWave.add(threadId)
      return true
    })
    const room = MAX_SNAPSHOT_THREADS - seen.size
    if (fresh.length > room) {
      console.warn(`[codex] a reattach follows ${room} more threads; ${fresh.length - room} left`)
    }
    const reading = fresh.slice(0, Math.max(0, room))
    reading.forEach(({ threadId }) => seen.add(threadId))
    const reads = await Promise.all(
      reading.map(({ threadId, source }) => readThread(threadId, timeoutMs, source))
    )
    const named = reads.flatMap((read, i) => record(reading[i]!.threadId, read))
    return [...new Set(named)].map((threadId) => ({ threadId }))
  }
  const readThread = (threadId: string, timeoutMs: number, source?: ChildSource | null) =>
    readKeptThread({
      connection: input.connection,
      translator: input.translator,
      threadId,
      primary: threadId === input.threadId,
      ...(source !== undefined ? { source } : {}),
      ...(threadId === input.threadId && input.savedTurn ? { savedTurn: input.savedTurn } : {}),
      ...(input.savedRunning ? { savedRunning: input.savedRunning } : {}),
      ...(input.savedRows ? { savedRows: input.savedRows } : {}),
      ...(input.savedHelpers ? { savedHelpers: input.savedHelpers } : {}),
      ...(input.signal ? { signal: input.signal } : {}),
      timeoutMs,
      onError: input.onError
    })
  /** Registers a read thread and seeds its turn; returns the children that turn spawned. */
  const record = (threadId: string, { turn, source }: ThreadRead): string[] => {
    if (threadId !== input.threadId) {
      if (source?.parentThreadId) {
        spawns.push(spawnOf(source.parentThreadId, threadId, source.label))
      } else {
        unparented.push(threadId)
      }
    }
    if (!turn) {
      return []
    }
    turns.push(turn)
    seedKeptTurn(input.translator, turn)
    // A child spawned in this turn may still run though no carried work names it.
    return turn.items.flatMap((item) =>
      item.type === CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE ? readReceiverThreadIds(item) : []
    )
  }
  // Loaded threads the budget skipped get one short read after every named child's, so a running
  // child among them still keeps its numbering and Stop target. Its metadata is asked beside it but
  // holds no read slot; one whose turn doesn't come back, or known not to be a spawned agent (a
  // review's thread), is left out.
  const readSkipped = async (skipped: readonly string[]) => {
    const deadline = Date.now() + SKIPPED_READ_GRACE_MS
    const found: Promise<void>[] = []
    await readBounded(skipped, SKIPPED_READ_CONCURRENCY, deadline, async (threadId, ms) => {
      if (seen.has(threadId) || seen.size >= MAX_SNAPSHOT_THREADS) {
        return
      }
      seen.add(threadId)
      const source = readSource(input.connection, threadId, ms).catch(() => null)
      const read = await readThread(threadId, ms, null)
      if (read.turn) {
        found.push(
          source.then((known) => {
            if (known?.spawned !== false) {
              record(threadId, { turn: read.turn, source: known })
            }
          })
        )
      }
    })
    await Promise.all(found)
  }
  // The chat's thread and the children named by carried work or a read turn come first.
  let wave = [input.threadId, ...(input.carriedThreadIds ?? [])].map((threadId) => ({ threadId }))
  while (wave.length > 0) {
    wave = await readWave(wave)
  }
  const extra = (await loading).filter((threadId) => !seen.has(threadId))
  if (extra.length > 0) {
    const loaded = await loadedChildren({
      connection: input.connection,
      ids: extra,
      room: MAX_SNAPSHOT_THREADS - seen.size,
      onError: input.onError
    })
    // Children only the inventory found are read on a short leash: they hold this chat's launch slot.
    wave = loaded.children
    while (wave.length > 0) {
      wave = await readWave(wave, Math.min(input.timeoutMs, LOADED_TURN_TIMEOUT_MS))
    }
    await readSkipped(loaded.skipped)
  }
  // A spawn in a read turn names the real parent (restated with that turn); a guess must not win.
  const spawned = new Set(
    turns.flatMap(({ items }) =>
      items.flatMap((item) =>
        item.type === CODEX_COLLAB_AGENT_TOOL_CALL_ITEM_TYPE ? readReceiverThreadIds(item) : []
      )
    )
  )
  for (const threadId of unparented) {
    if (!spawned.has(threadId)) {
      spawns.push(spawnOf(input.threadId, threadId))
    }
  }
  return { turns, spawns: parentsFirst(spawns, input.threadId) }
}

/**
 * A kept agent's snapshot, plus its running commands' saved output, before its replay is let go.
 * When the chat's own thread can't be read, the agent goes back to the daemon with its unread
 * output and the open fails retryably: a later send reattaches it. Unnumbered, the replay would
 * overwrite saved rows; ending the agent would lose its work.
 */
export async function openKeptCodexState(input: {
  connection: Pick<CodexAppServerConnection, 'request' | 'relay'>
  translator: CodexJournalTranslator
  chatKey: string
  threadId: string
  journal: {
    reads: Pick<
      StructuredAgentSessionHistoryJournal['reads'],
      'itemBody' | 'visitItems' | 'historyItems'
    >
  } | null
  timeoutMs: number
  signal?: AbortSignal
  /** Helpers are rebuilt from history next: their commands' output is seeded from those rows. */
  helpersLater?: boolean
  /** Helpers that have a saved card; absent when the cards are unread. */
  savedHelpers?: ReadonlySet<string>
  onError: (threadId: string, error: unknown) => void
}): Promise<KeptCodexSnapshot & { runningTools?: ReadonlySet<string> }> {
  const { connection, translator, journal } = input
  const seedsNow = (threadId?: string) => !input.helpersLater || threadId === input.threadId
  const saved =
    connection.relay?.rebuilt === true
      ? await savedRunningCodexRows(journal?.reads, input.threadId).catch(() => null)
      : null
  translator.seedSavedRows(saved?.historyRows)
  const snapshot = await readKeptCodexSnapshot({
    ...input,
    ...(journal
      ? {
          savedTurn: savedTurnTiming(journal.reads, input.chatKey, input.threadId),
          savedRows: { sessionId: input.chatKey, reads: journal.reads }
        }
      : {}),
    ...(saved ? { savedRunning: saved.running } : {}),
    carriedThreadIds: [...keptCodexThreadIds(connection.relay), ...(saved?.helpers ?? [])],
    ownServer: connection.relay?.ownServer === true
  }).catch(async (error: unknown) => {
    // Whoever aborted closes the agent or hands it over; keeping it here would hide it from Stop.
    if (input.signal?.aborted) {
      throw error
    }
    input.onError(input.threadId, error)
    await connection.relay?.keep?.()
    throw new AgentSessionStartFailure(
      new KeptProviderRelayUnreachableError(input.chatKey),
      'never',
      agentSessionFailureFact('startFailed', {
        detail: providerDiagnostic(KEPT_UNREACHABLE_DETAIL, 'person'),
        neverReachedAgent: true
      })
    )
  })
  const own = snapshot.turns.filter(({ threadId }) => seedsNow(threadId))
  await seedKeptCodexCommandOutput(translator, journal, own)
  const open = saved ? openSavedCodexCommands(snapshot.turns, saved.commands) : undefined
  await seedCarriedKeptCodexCommands(
    translator,
    journal,
    snapshot.turns,
    (connection.relay?.openWork()?.command ?? open)?.filter(([threadId]) => seedsNow(threadId))
  )
  return open && saved ? { ...snapshot, open, runningTools: saved.running } : snapshot
}
