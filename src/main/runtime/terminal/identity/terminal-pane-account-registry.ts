import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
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

type RegistryFile = { version: 1; panes: Record<string, TerminalPaneAccountRecord> }

const MAX_TRACKED_PANES = 2000

let cached: RegistryFile | null = null
let warmInFlight: Promise<void> | null = null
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
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null
  }
  const r = Object.entries(raw)
  const get = (k: string): unknown => r.find(([key]) => key === k)?.[1]
  const provider = get('provider')
  const paneKey = get('paneKey')
  const incarnationId = get('incarnationId')
  const accountId = get('accountId')
  const launchTokenHash = get('launchTokenHash')
  const sessionId = get('sessionId')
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

function parseRegistry(raw: string | null): RegistryFile {
  const empty: RegistryFile = { version: 1, panes: {} }
  if (!raw) {
    return empty
  }
  try {
    const parsed: unknown = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return empty
    }
    const panesEntry = Object.entries(parsed).find(([k]) => k === 'panes')?.[1]
    if (!panesEntry || typeof panesEntry !== 'object' || Array.isArray(panesEntry)) {
      return empty
    }
    for (const [ptyId, value] of Object.entries(panesEntry)) {
      const record = parseRecord(value)
      if (record) {
        empty.panes[ptyId] = record
      }
    }
  } catch {
    return empty
  }
  return trimPanes(empty)
}

function trimPanes(file: RegistryFile): RegistryFile {
  const keys = Object.keys(file.panes)
  if (keys.length <= MAX_TRACKED_PANES) {
    return file
  }
  const next: Record<string, TerminalPaneAccountRecord> = {}
  for (const key of keys.slice(keys.length - MAX_TRACKED_PANES)) {
    next[key] = file.panes[key]!
  }
  return { version: 1, panes: next }
}

function trimPending(): void {
  while (pending.size > MAX_TRACKED_PANES) {
    const oldest = pending.keys().next().value
    if (oldest === undefined) {
      break
    }
    pending.delete(oldest)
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
  let changed = false
  const nextPanes: Record<string, TerminalPaneAccountRecord> = { ...cached.panes }
  for (const [ptyId, record] of snapshot) {
    if (record) {
      if (!sameRecord(nextPanes[ptyId], record)) {
        nextPanes[ptyId] = record
        changed = true
      }
    } else if (ptyId in nextPanes) {
      delete nextPanes[ptyId]
      changed = true
    }
  }
  if (!changed) {
    for (const [ptyId, record] of snapshot) {
      if (pending.get(ptyId) === record) {
        pending.delete(ptyId)
      }
    }
    return true
  }
  const next = trimPanes({ version: 1, panes: nextPanes })
  const path = registryPath()
  const tmp = `${path}.${process.pid}.${Date.now()}.tmp`
  try {
    await mkdir(dirname(path), { recursive: true })
    await writeFile(tmp, `${JSON.stringify(next)}\n`, { encoding: 'utf-8', mode: 0o600 })
    await rename(tmp, path)
    cached = next
    for (const [ptyId, record] of snapshot) {
      if (pending.get(ptyId) === record) {
        pending.delete(ptyId)
      }
    }
    return true
  } catch (error) {
    console.warn('[terminal-pane-accounts] Failed to persist registry:', error)
    await rm(tmp, { force: true }).catch(() => {})
    return false
  }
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
  const current = pending.has(ptyId) ? pending.get(ptyId) : cached?.panes[ptyId]
  if (record === null && cached !== null && current == null) {
    return
  }
  if (record !== null && sameRecord(current, record)) {
    return
  }
  pending.delete(ptyId)
  pending.set(ptyId, record)
  trimPending()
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
  return cached?.panes[ptyId] ?? null
}

export const isTerminalPaneAccountsWarm = (): boolean => cached !== null

export function warmTerminalPaneAccounts(): Promise<void> {
  if (cached) {
    return Promise.resolve()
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
          cached = { version: 1, panes: {} }
        }
      }
    )
    .finally(() => {
      if (warmInFlight === read) {
        warmInFlight = null
      }
    })
  warmInFlight = read
  return read
}

export async function flushTerminalPaneAccounts(): Promise<void> {
  while (flushInFlight) {
    await flushInFlight
  }
  if (pending.size > 0) {
    await flushAsync()
  }
}

export function resetTerminalPaneAccountRegistryForTests(): void {
  cached = null
  warmInFlight = null
  flushInFlight = null
  pending.clear()
}
