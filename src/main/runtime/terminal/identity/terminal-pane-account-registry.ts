import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { getOrcaUserDataPath } from '../../../codex/configuration/homes/codex-home-paths'

export type TerminalPaneAccountProvider = 'claude' | 'antigravity' | 'codex'

export type TerminalPaneAccountRecord = {
  provider: TerminalPaneAccountProvider
  paneKey: string
  /** PTY process incarnation; required to reject reused PTY IDs after teardown. */
  incarnationId: string
  /** Hydrated launch-token hash when available at bind time. */
  launchTokenHash?: string
  /** Managed account ID, or null for proven system-default account. */
  accountId: string | null
  /** Provider session/conversation ID when known at bind time. */
  sessionId?: string
}

type RegistryFile = {
  version: 1
  panes: Record<string, TerminalPaneAccountRecord>
}

let cached: RegistryFile | null = null
let warmInFlight: Promise<void> | null = null
const pending = new Map<string, TerminalPaneAccountRecord | null>()

const registryPath = (): string => join(getOrcaUserDataPath(), 'terminal-pane-accounts.json')

const isProvider = (v: unknown): v is TerminalPaneAccountProvider =>
  v === 'claude' || v === 'antigravity' || v === 'codex'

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
  return empty
}

function loadSync(): RegistryFile {
  if (cached) {
    return cached
  }
  try {
    cached = parseRegistry(readFileSync(registryPath(), 'utf-8'))
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      return { version: 1, panes: {} }
    }
    cached = { version: 1, panes: {} }
  }
  return cached
}

function flushSync(): void {
  if (pending.size === 0) {
    return
  }
  const base = loadSync()
  const next: RegistryFile = { version: 1, panes: { ...base.panes } }
  for (const [ptyId, record] of pending) {
    if (record) {
      next.panes[ptyId] = record
    } else {
      delete next.panes[ptyId]
    }
  }
  const path = registryPath()
  const tmp = `${path}.${process.pid}.tmp`
  try {
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(tmp, `${JSON.stringify(next)}\n`, { encoding: 'utf-8', mode: 0o600 })
    renameSync(tmp, path)
    cached = next
    pending.clear()
  } catch (error) {
    console.warn('[terminal-pane-accounts] Failed to persist registry:', error)
    try {
      rmSync(tmp, { force: true })
    } catch {}
  }
}

export function recordTerminalPaneAccount(
  ptyId: string,
  record: TerminalPaneAccountRecord | null
): void {
  if (!ptyId) {
    return
  }
  pending.set(ptyId, record)
  flushSync()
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

export type PersistedPaneAccountMatch =
  | { matched: true; accountId: string | null }
  | { matched: false; hasRecord: boolean }

/** Validates persisted pane identity against current provider, pane, incarnation, token, and session. */
export function matchTerminalPaneAccount(
  record: TerminalPaneAccountRecord | null | undefined,
  expected: {
    provider: TerminalPaneAccountProvider
    paneKey: string
    incarnationId: string | null | undefined
    launchTokenHash?: string | null
    sessionId?: string | null
  }
): PersistedPaneAccountMatch {
  if (!record) {
    return { matched: false, hasRecord: false }
  }
  const tokenMismatch =
    Boolean(record.launchTokenHash) &&
    Boolean(expected.launchTokenHash) &&
    record.launchTokenHash !== expected.launchTokenHash
  const sessionMismatch =
    Boolean(record.sessionId) &&
    Boolean(expected.sessionId) &&
    record.sessionId !== expected.sessionId
  if (
    record.provider !== expected.provider ||
    record.paneKey !== expected.paneKey ||
    !expected.incarnationId ||
    record.incarnationId !== expected.incarnationId ||
    tokenMismatch ||
    sessionMismatch
  ) {
    return { matched: false, hasRecord: true }
  }
  return { matched: true, accountId: record.accountId }
}

export type PersistedPaneAccountOps = {
  match: (
    provider: TerminalPaneAccountProvider,
    pane: {
      paneKey: string
      pty: { ptyId: string; incarnationId?: string | null }
      session?: { id: string } | null
    }
  ) => PersistedPaneAccountMatch
  note: (
    provider: 'claude' | 'antigravity',
    ptyId: string,
    accountId: string | null | undefined,
    sessionId?: string | null
  ) => void
  forget: (ptyId: string) => void
}

export function createPersistedPaneAccountOps<T extends { incarnationId?: string | null }>(
  ptysById: ReadonlyMap<string, T>,
  paneOfPty: (pty: T | undefined) => { paneKey: string | null },
  hooks: { getHydratedLaunchTokenHashForPaneKey(paneKey: string): string | undefined }
): PersistedPaneAccountOps {
  return {
    match: (provider, pane) =>
      matchTerminalPaneAccount(peekTerminalPaneAccount(pane.pty.ptyId), {
        provider,
        paneKey: pane.paneKey,
        incarnationId: pane.pty.incarnationId,
        launchTokenHash: hooks.getHydratedLaunchTokenHashForPaneKey(pane.paneKey),
        sessionId: pane.session?.id
      }),
    note: (provider, ptyId, accountId, sessionId) => {
      if (accountId === undefined) {
        forgetTerminalPaneAccount(ptyId)
        return
      }
      const pty = ptysById.get(ptyId)
      const paneKey = paneOfPty(pty).paneKey
      if (!pty?.incarnationId || !paneKey) {
        return
      }
      const launchTokenHash = hooks.getHydratedLaunchTokenHashForPaneKey(paneKey)
      recordTerminalPaneAccount(ptyId, {
        provider,
        paneKey,
        incarnationId: pty.incarnationId,
        accountId,
        ...(launchTokenHash ? { launchTokenHash } : {}),
        ...(sessionId ? { sessionId } : {})
      })
    },
    forget: (ptyId) => forgetTerminalPaneAccount(ptyId)
  }
}

export function resetTerminalPaneAccountRegistryForTests(): void {
  cached = null
  warmInFlight = null
  pending.clear()
}
