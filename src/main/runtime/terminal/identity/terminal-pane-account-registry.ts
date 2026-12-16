import { isRecord } from '../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'
import { appendFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { getOrcaUserDataPath } from '../../../codex/configuration/homes/codex-home-paths'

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
let loggedChanges = 0
let warmInFlight: Promise<boolean> | null = null
let flushInFlight: Promise<void> | null = null
const pending = new Map<string, TerminalPaneAccountRecord | null>()

const registryPath = (): string => join(getOrcaUserDataPath(), 'terminal-pane-accounts.json')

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

function parseRegistry(raw: string): Panes {
  const panes: Panes = new Map()
  // A v1 snapshot may span lines. Each later batch starts with a newline and an array.
  const [base, ...batches] = raw.split(/\n(?=\[)/)
  loggedChanges = 0
  if (base?.trim()) {
    try {
      const parsed: unknown = JSON.parse(base)
      if (isRecord(parsed) && isRecord(parsed.panes)) {
        for (const [id, value] of Object.entries(parsed.panes)) {
          const record = parseRecord(value)
          if (record) {
            panes.set(id, record)
          }
        }
        trimPanes(panes)
      }
    } catch {
      // A malformed legacy snapshot must not hide subsequent writes.
    }
  }
  for (const batch of batches) {
    let rows: unknown
    try {
      rows = JSON.parse(batch)
    } catch {
      // An interrupted append leaves the preceding batches intact.
      continue
    }
    if (!Array.isArray(rows)) {
      continue
    }
    const changes: Change[] = []
    for (const row of rows) {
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

function trimPanes(panes: Map<string, TerminalPaneAccountRecord | null>): void {
  while (panes.size > MAX_TRACKED_PANES) {
    const oldest = panes.keys().next().value
    if (oldest === undefined) {
      break
    }
    panes.delete(oldest)
  }
}

// Bound each turn of the main loop while the serialized writer checkpoints live rows.
async function* checkpoint(panes: Panes): AsyncGenerator<string> {
  let chunk: Change[] = []
  for (const entry of panes) {
    chunk.push(entry)
    if (chunk.length === 100) {
      yield `\n${JSON.stringify(chunk)}`
      chunk = []
    }
  }
  if (chunk.length) {
    yield `\n${JSON.stringify(chunk)}`
  }
}

async function compact(path: string, panes: Panes): Promise<void> {
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await writeFile(tmp, checkpoint(panes), { mode: 0o600 })
    await rename(tmp, path)
    loggedChanges = panes.size
  } catch (error) {
    loggedChanges = 0
    console.warn('[terminal-pane-accounts] Failed to compact registry:', error)
    await rm(tmp, { force: true }).catch(() => {})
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
  const changes = snapshot.filter(([id, record]) =>
    record ? !sameRecord(panes.get(id), record) : panes.has(id)
  )
  if (changes.length) {
    const path = registryPath()
    try {
      await mkdir(dirname(path), { recursive: true })
      // Prefix the separator so a torn tail cannot swallow the next committed batch.
      await appendFile(path, `\n${JSON.stringify(changes)}`, { mode: 0o600 })
    } catch (error) {
      console.warn('[terminal-pane-accounts] Failed to persist registry:', error)
      return false
    }
    applyChanges(panes, changes)
    loggedChanges += changes.length
    if (loggedChanges >= 2 * MAX_TRACKED_PANES) {
      await compact(path, panes)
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
  const read = readFile(registryPath(), 'utf-8')
    .then(
      (raw) => {
        if (warmInFlight === read && !cached) {
          cached = parseRegistry(raw)
        }
      },
      (error: unknown) => {
        if (warmInFlight === read && !cached && isDefinitiveAbsence(error)) {
          cached = new Map()
          loggedChanges = 0
        }
      }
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

export async function flushTerminalPaneAccounts(): Promise<void> {
  while (flushInFlight) {
    await flushInFlight
  }
  if (pending.size > 0) {
    scheduleFlush()
    while (flushInFlight) {
      await flushInFlight
    }
  }
}

export function resetTerminalPaneAccountRegistryForTests(): void {
  cached = null
  loggedChanges = 0
  warmInFlight = null
  flushInFlight = null
  pending.clear()
}
