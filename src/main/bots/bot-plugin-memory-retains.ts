import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOpenerRows } from '../../shared/agent-session/journal/agent-session-journal-turn-opener'
import { agentJournalTurnOpener } from '../../shared/agent-session/journal/agent-session-journal-turn-opener'
import { BoundedMap } from '../../shared/collections/bounded-map'
import { awaitWithinDeadline, withTimeout } from '../../shared/concurrency/promise-timeout-fallback'
import type { TurnEndedRows } from '../native-chat/agent-session-wire/structured-agent-session-turn-context'

export type RetainResult = 'retained' | 'retryable' | 'stopped' | 'failed'

export type RetainBinding = {
  current: (opener?: AgentJournalMessageItem) => boolean
  retain: (
    text: string,
    deadline: number,
    opener?: AgentJournalMessageItem
  ) => Promise<RetainResult>
  textOf: (message: AgentJournalMessageItem) => string | null
}

type MemoryEntry = { itemId: string; binding: RetainBinding }
type OpenerLookup =
  | { kind: 'opener'; itemId: string; message: AgentJournalMessageItem }
  | { kind: 'none' }
  | { kind: 'retryable' }
type ReadItems = (since: number | null) => Promise<TurnEndedRows>

const RETAIN_TIMEOUT_MS = 5_000
const MAX_RETAIN_ATTEMPTS = 3

export function createMemoryRetainer() {
  const entries = new BoundedMap<string, MemoryEntry>({ maxEntries: 2000 })
  const retainedTurns = new BoundedMap<string, boolean>({ maxEntries: 4000 })
  const uncertainTurns = new BoundedMap<string, boolean>({ maxEntries: 4000 })
  const attempts = new BoundedMap<string, number>({ maxEntries: 4000 })
  const pending = new Map<string, Set<Promise<void>>>()
  const inFlight = new Set<string>()
  const pair = (first: string, second: string) => `${first}\0${second}`

  const track = (sessionId: string, run: () => Promise<void>): Promise<void> => {
    const promise = Promise.resolve().then(run)
    const settled = promise.then(
      () => undefined,
      () => undefined
    )
    let set = pending.get(sessionId)
    if (!set) {
      set = new Set()
      pending.set(sessionId, set)
    }
    const sessionPending = set
    sessionPending.add(settled)
    void settled.then(() => {
      sessionPending.delete(settled)
      if (sessionPending.size === 0) {
        pending.delete(sessionId)
      }
    })
    return promise
  }

  const wait = async (sessionId: string, timeoutMs = RETAIN_TIMEOUT_MS): Promise<void> => {
    const set = pending.get(sessionId)
    if (!set || set.size === 0 || timeoutMs <= 0) {
      return
    }
    await withTimeout(
      Promise.all(set).then(() => undefined),
      timeoutMs,
      undefined
    )
  }

  const resolveOpener = async (
    rows: ReadItems,
    turnId: string,
    deadline: number
  ): Promise<OpenerLookup> => {
    const read = await awaitWithinDeadline(rows(null), deadline, Date.now)
    if (!read.ok) {
      return { kind: 'retryable' }
    }
    const journal: AgentJournalTurnOpenerRows = read.value
    const turn = journal.items.findLast(
      ({ body }) => body.kind === 'turn' && body.turnId === turnId && body.state !== 'running'
    )
    if (turn?.body.kind !== 'turn' || !turn.body.userItemId) {
      return { kind: 'none' }
    }
    const opener = agentJournalTurnOpener(journal, turn.body.userItemId)
    if (opener?.body.kind !== 'message') {
      return { kind: 'none' }
    }
    return { kind: 'opener', itemId: opener.itemId, message: opener.body }
  }

  const retainOnce = async (
    sessionId: string,
    turnId: string,
    readItems: ReadItems,
    deadline: number
  ): Promise<'retained' | 'retryable' | 'stopped' | 'failed' | 'none'> => {
    const lookup = await resolveOpener(readItems, turnId, deadline)
    if (lookup.kind === 'retryable') {
      return 'retryable'
    }
    if (lookup.kind === 'none') {
      return 'none'
    }
    const entryKey = pair(sessionId, lookup.itemId)
    const entry = entries.get(entryKey)
    if (!entry) {
      return 'none'
    }
    if (!entry.binding.current(lookup.message)) {
      entries.delete(entryKey)
      return 'stopped'
    }
    const text = entry.binding.textOf(lookup.message)
    if (!text) {
      entries.delete(entryKey)
      return 'retained'
    }
    const result = await entry.binding.retain(text, deadline, lookup.message)
    if (result === 'retained' || result === 'stopped') {
      entries.delete(entryKey)
    }
    return result
  }

  const schedule = (sessionId: string, turnId: string, readItems: ReadItems): void => {
    const turnKey = pair(sessionId, turnId)
    if (retainedTurns.get(turnKey) || uncertainTurns.get(turnKey) || inFlight.has(turnKey)) {
      return
    }
    inFlight.add(turnKey)
    const run = async () => {
      const deadline = Date.now() + RETAIN_TIMEOUT_MS
      let tried = false
      try {
        while ((attempts.peek(turnKey) ?? 0) < MAX_RETAIN_ATTEMPTS) {
          tried = true
          attempts.set(turnKey, (attempts.peek(turnKey) ?? 0) + 1)
          const result = await retainOnce(sessionId, turnId, readItems, deadline)
          if (result === 'retained') {
            retainedTurns.set(turnKey, true)
            return
          }
          if (result === 'stopped' || result === 'none') {
            return
          }
          if (result === 'failed') {
            uncertainTurns.set(turnKey, true)
            console.warn('[bots] bot memory retain failed:', turnId)
            return
          }
          if (Date.now() >= deadline) {
            break
          }
        }
        if (tried && !retainedTurns.get(turnKey) && !uncertainTurns.get(turnKey)) {
          console.warn('[bots] bot memory retain failed or timed out:', turnId)
        }
      } catch (error) {
        uncertainTurns.set(turnKey, true)
        console.warn('[bots] bot memory retain failed:', error)
      } finally {
        inFlight.delete(turnKey)
      }
    }
    void track(sessionId, run).catch(() => undefined)
  }

  const drop = (sessionId: string, turnId: string, readItems: ReadItems): void => {
    const run = async () => {
      const lookup = await resolveOpener(readItems, turnId, Date.now() + RETAIN_TIMEOUT_MS)
      if (lookup.kind !== 'opener') {
        return
      }
      const turnKey = pair(sessionId, turnId)
      if (inFlight.has(turnKey) || retainedTurns.get(turnKey)) {
        return
      }
      entries.delete(pair(sessionId, lookup.itemId))
    }
    void track(sessionId, run).catch(() => undefined)
  }

  const dispose = async (): Promise<void> => {
    for (;;) {
      const runs = [...pending.values()].flatMap((set) => [...set])
      if (runs.length === 0) {
        return
      }
      await Promise.all(runs)
    }
  }

  return {
    remember: (sessionId: string, itemId: string, binding: RetainBinding): void => {
      entries.set(pair(sessionId, itemId), { itemId, binding })
    },
    schedule,
    drop,
    wait,
    dispose
  }
}
