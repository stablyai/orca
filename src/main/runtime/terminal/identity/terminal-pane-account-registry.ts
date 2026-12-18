import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { createHash, randomUUID } from 'node:crypto'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  appendBatch,
  readOptional,
  writePaneAccountSnapshot
} from './terminal-pane-account-storage'
import { getTopoUserDataPath } from '../../../codex/configuration/homes/codex-home-paths'

export type TerminalPaneAccountProvider = 'claude' | 'antigravity' | 'codex'

export type TerminalPaneAccountRecord = {
  provider: TerminalPaneAccountProvider
  paneKey: string
  /** PTY process incarnation; required to reject reused PTY IDs after teardown. */
  incarnationId: string
  /** Launch-token hash when bound to an explicit launch token. */
  launchTokenHash?: string
  /** Managed account ID, or null for proven system-default account. */
  accountId: string | null
  /** Provider session/conversation ID when known at bind time. */
  sessionId?: string
}

type Panes = Map<string, TerminalPaneAccountRecord>
type Change = [string, TerminalPaneAccountRecord | null]

const MAX_TRACKED_PANES = 2000

let cached: Panes | null = null
let generation = ''
let loggedChanges = 0
let checkpointAt = 0
let warmInFlight: Promise<boolean> | null = null
let flushInFlight: Promise<void> | null = null
const pending = new Map<string, TerminalPaneAccountRecord | null>()
// A failed append may still have committed its bytes, so the cache cannot vouch for these IDs.
const uncertain = new Set<string>()

const registryPath = (): string => join(getTopoUserDataPath(), 'terminal-pane-accounts.json')

const journalPath = (): string => join(getTopoUserDataPath(), 'terminal-pane-accounts.jsonl')

const isProvider = (v: unknown): v is TerminalPaneAccountProvider =>
  v === 'claude' || v === 'antigravity' || v === 'codex'

const sameRecord = (
  a: TerminalPaneAccountRecord | null | undefined,
  b: TerminalPaneAccountRecord | null | undefined
): boolean =>
  a === b ||
  Boolean(
    a &&
    b &&
    a.provider === b.provider &&
    a.paneKey === b.paneKey &&
    a.incarnationId === b.incarnationId &&
    a.accountId === b.accountId &&
    a.launchTokenHash === b.launchTokenHash &&
    a.sessionId === b.sessionId
  )

function parseRecord(raw: unknown): TerminalPaneAccountRecord | null {
  if (!isRecord(raw)) {
    return null
  }
  const { provider, paneKey, incarnationId, accountId, launchTokenHash, sessionId } = raw
  if (
    !isProvider(provider) ||
    typeof paneKey !== 'string' ||
    !paneKey ||
    typeof incarnationId !== 'string' ||
    !incarnationId ||
    (accountId !== null && typeof accountId !== 'string')
  ) {
    return null
  }
  return {
    provider,
    paneKey,
    incarnationId,
    accountId,
    ...(typeof launchTokenHash === 'string' && launchTokenHash ? { launchTokenHash } : {}),
    ...(typeof sessionId === 'string' && sessionId ? { sessionId } : {})
  }
}

function applyChanges(panes: Panes, changes: Change[]): void {
  for (const [id, record] of changes) {
    if (record) {
      panes.set(id, record)
    } else {
      panes.delete(id)
    }
  }
  trimPanes(panes)
}

function parseJson(raw: string): unknown {
  try {
    return JSON.parse(raw)
  } catch {
    return null
  }
}

function parseRegistry(base: string, journal: string): Panes {
  const panes: Panes = new Map()
  const parsed = base && parseJson(base)
  // A downgrade may replace the snapshot without knowing about the journal.
  generation =
    isRecord(parsed) && typeof parsed.generation === 'string'
      ? parsed.generation
      : createHash('sha256').update(base).digest('hex')
  if (isRecord(parsed) && isRecord(parsed.panes)) {
    for (const [id, value] of Object.entries(parsed.panes)) {
      const record = parseRecord(value)
      if (record) {
        panes.set(id, record)
      }
    }
    trimPanes(panes)
  }
  checkpointAt = 2 * MAX_TRACKED_PANES - panes.size
  loggedChanges = 0
  for (const line of journal.split('\n')) {
    if (!line) {
      continue
    }
    const batch = parseJson(line)
    if (!Array.isArray(batch) || batch[0] !== generation || !Array.isArray(batch[1])) {
      continue
    }
    const changes: Change[] = []
    for (const row of batch[1]) {
      if (!Array.isArray(row) || typeof row[0] !== 'string') {
        continue
      }
      const record = parseRecord(row[1])
      if (record || row[1] === null) {
        changes.push([row[0], record])
      }
    }
    applyChanges(panes, changes)
    loggedChanges += changes.length
  }
  return panes
}

function trimPanes(panes: Map<string, unknown> | Set<string>): void {
  while (panes.size > MAX_TRACKED_PANES) {
    const oldest = panes.keys().next().value
    if (oldest === undefined) {
      break
    }
    panes.delete(oldest)
  }
}

async function compact(path: string, panes: Panes): Promise<void> {
  const next = randomUUID()
  try {
    await writePaneAccountSnapshot(path, panes, next)
    generation = next
    loggedChanges = 0
    checkpointAt = 2 * MAX_TRACKED_PANES - panes.size
    uncertain.clear()
    // After rename, even an interrupted cleanup leaves the old generation inert.
    await rm(journalPath(), { force: true })
  } catch (error) {
    checkpointAt = loggedChanges + MAX_TRACKED_PANES
    console.warn('[terminal-pane-accounts] Failed to compact registry:', error)
  }
}

async function flushAsync(): Promise<boolean> {
  if (pending.size === 0) {
    return true
  }
  await warmTerminalPaneAccounts()
  if (!cached) {
    // Non-ENOENT read error: never overwrite an unreadable registry with an empty base.
    return false
  }
  const snapshot = [...pending.entries()]
  const panes = cached
  const changes = snapshot.filter(
    ([id, record]) =>
      uncertain.has(id) || (record ? !sameRecord(panes.get(id), record) : panes.has(id))
  )
  if (changes.length) {
    try {
      await appendBatch(journalPath(), generation, changes)
    } catch (error) {
      for (const [id] of changes) {
        uncertain.delete(id)
        uncertain.add(id)
      }
      trimPanes(uncertain)
      console.warn('[terminal-pane-accounts] Failed to persist registry:', error)
      return false
    }
    for (const [id] of changes) {
      uncertain.delete(id)
    }
    applyChanges(panes, changes)
    loggedChanges += changes.length
    if (loggedChanges >= checkpointAt) {
      await compact(registryPath(), panes)
    }
  }
  for (const [ptyId, record] of snapshot) {
    if (pending.get(ptyId) === record) {
      pending.delete(ptyId)
    }
  }
  return true
}

function scheduleFlush(): void {
  if (flushInFlight) {
    return
  }
  const run = flushAsync().then((flushed) => {
    if (flushInFlight === run) {
      flushInFlight = null
      if (flushed && pending.size > 0 && cached !== null) {
        scheduleFlush()
      }
    }
  })
  flushInFlight = run
}

export function recordTerminalPaneAccount(
  ptyId: string,
  record: TerminalPaneAccountRecord | null
): void {
  if (!ptyId) {
    return
  }
  const current = pending.has(ptyId) ? pending.get(ptyId) : cached?.get(ptyId)
  if (record === null ? cached !== null && current == null : sameRecord(current, record)) {
    return
  }
  pending.delete(ptyId)
  pending.set(ptyId, record)
  trimPanes(pending)
  scheduleFlush()
}

export const forgetTerminalPaneAccount = (ptyId: string): void =>
  recordTerminalPaneAccount(ptyId, null)

export function peekTerminalPaneAccount(ptyId: string): TerminalPaneAccountRecord | null {
  if (pending.has(ptyId)) {
    return pending.get(ptyId) ?? null
  }
  if (!cached) {
    void warmTerminalPaneAccounts()
  }
  return cached?.get(ptyId) ?? null
}

export const isTerminalPaneAccountsWarm = (): boolean => cached !== null

export function warmTerminalPaneAccounts(): Promise<boolean> {
  if (cached) {
    return Promise.resolve(true)
  }
  if (warmInFlight) {
    return warmInFlight
  }
  const path = registryPath()
  const read = Promise.all([readOptional(path), readOptional(journalPath())])
    .then(
      ([base, journal]) => {
        if (warmInFlight === read && !cached) {
          cached = parseRegistry(base, journal)
        }
      },
      () => undefined
    )
    .finally(() => {
      if (warmInFlight === read) {
        warmInFlight = null
      }
    })
    .then(isTerminalPaneAccountsWarm)
  warmInFlight = read
  return read
}

async function drainWrites(): Promise<void> {
  while (flushInFlight) {
    await flushInFlight
  }
}

export async function flushTerminalPaneAccounts(): Promise<void> {
  await drainWrites()
  if (pending.size > 0) {
    scheduleFlush()
    await drainWrites()
  }
}

/** Publish a v1 snapshot for older builds before leaving the daemon running. */
export async function checkpointTerminalPaneAccounts(): Promise<void> {
  await flushTerminalPaneAccounts()
  if (!cached || !loggedChanges || flushInFlight || pending.size) {
    return
  }
  const run = compact(registryPath(), cached).finally(() => {
    flushInFlight = null
    if (pending.size) {
      scheduleFlush()
    }
  })
  flushInFlight = run
  await run
  await flushTerminalPaneAccounts()
}

export function resetTerminalPaneAccountRegistryForTests(): void {
  cached = null
  loggedChanges = 0
  warmInFlight = null
  flushInFlight = null
  pending.clear()
  uncertain.clear()
}
