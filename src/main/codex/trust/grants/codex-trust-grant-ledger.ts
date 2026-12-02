import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { readFile, rm, writeFile } from 'node:fs/promises'
import { isDeepStrictEqual } from 'node:util'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { dirname, join } from 'node:path'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { withFileTransactionLock } from '../../../filesystem/file-transaction-lock'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import '../toml/config-toml-trust'
import { normalizeCodexTrustProjectPath as getCodexTrustGrantHomeKey } from '../identity/codex-trust-identity'

// Cache verified grants per home to avoid repeating launch-blocking RPCs.

export type CodexTrustGrantBinaryStamp =
  | { kind: 'native'; path: string; size: number; mtimeMs: number }
  | { kind: 'wsl'; distro: string; path: string; version: string }

export type CodexTrustGrantLedgerEntry = {
  /** getCodexHookTrustSignature() of the granted hook identity. */
  signature: string
  /** Codex-computed hash verified as trusted via hooks/list. */
  trustedHash: string
}

export type CodexTrustGrantLedgerHome = {
  binary: CodexTrustGrantBinaryStamp | null
  /** Keyed by normalizeHookTrustKeyForLookup(trust key). */
  entries: Record<string, CodexTrustGrantLedgerEntry>
}

type CodexTrustGrantLedgerFile = {
  version: 1
  homes: Record<string, CodexTrustGrantLedgerHome & { generation?: string }>
}

type LedgerCleanup = {
  ledgerPath: string
  homes: Readonly<CodexTrustGrantLedgerFile['homes']>
  removed: Set<string>
}

const activeCleanup = new AsyncLocalStorage<LedgerCleanup>()

// Reading grants must not create Orca's managed home.
export function getCodexTrustGrantLedgerPath(): string {
  return join(dirname(resolveOrcaManagedCodexHomePath()), 'trust-grant-ledger.json')
}

/** Return null on read errors so writes cannot erase other homes' unreadable grants. */
function readLedgerFileOrNull(ledgerPath: string): CodexTrustGrantLedgerFile | null {
  try {
    return parseLedgerFile(readFileSync(ledgerPath, 'utf-8'))
  } catch (error) {
    return isDefinitiveAbsence(error) ? emptyLedger() : null
  }
}

function emptyLedger(): CodexTrustGrantLedgerFile {
  return { version: 1, homes: {} }
}

function parseLedgerFile(rawLedger: string | null): CodexTrustGrantLedgerFile {
  const empty = emptyLedger()
  if (rawLedger === null) {
    return empty
  }
  try {
    const parsed: unknown = JSON.parse(rawLedger)
    if (
      !parsed ||
      typeof parsed !== 'object' ||
      Array.isArray(parsed) ||
      (parsed as CodexTrustGrantLedgerFile).version !== 1
    ) {
      return empty
    }
    const homes = (parsed as CodexTrustGrantLedgerFile).homes
    if (!homes || typeof homes !== 'object' || Array.isArray(homes)) {
      return empty
    }
    return { version: 1, homes }
  } catch {
    // Corruption costs another grant session but must not block hook installation.
    return empty
  }
}

function readLedgerSource(ledgerPath: string): Promise<string | null> {
  return readFile(ledgerPath, 'utf8').catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
}

async function persistLedgerFile(
  ledgerPath: string,
  file: CodexTrustGrantLedgerFile
): Promise<void> {
  const staged = `${ledgerPath}.${randomUUID()}.tmp`
  try {
    await writeFile(staged, `${JSON.stringify(file, null, 2)}\n`, { flag: 'wx', mode: 0o600 })
    await renameFileWithWindowsRetryAsync(staged, ledgerPath)
  } finally {
    await rm(staged, { force: true })
  }
}

export function readCodexTrustGrantLedgerHome(
  runtimeHomePath: string,
  ledgerPath = getCodexTrustGrantLedgerPath()
): CodexTrustGrantLedgerHome | null {
  const cleanup = activeCleanup.getStore()
  const key = getCodexTrustGrantHomeKey(runtimeHomePath)
  return cleanup?.ledgerPath === ledgerPath
    ? getCleanupHome(cleanup, key)
    : validateLedgerHome(readLedgerFileOrNull(ledgerPath)?.homes[key])
}

function getCleanupHome(cleanup: LedgerCleanup, key: string): CodexTrustGrantLedgerHome | null {
  return cleanup.removed.has(key) ? null : validateLedgerHome(cleanup.homes[key])
}

function validateLedgerHome(
  home: CodexTrustGrantLedgerHome | undefined
): CodexTrustGrantLedgerHome | null {
  if (!home || typeof home !== 'object' || Array.isArray(home)) {
    return null
  }
  if (!home.entries || typeof home.entries !== 'object' || Array.isArray(home.entries)) {
    return null
  }
  return { binary: home.binary, entries: home.entries }
}

export async function writeCodexTrustGrantLedgerHome(
  runtimeHomePath: string,
  home: CodexTrustGrantLedgerHome,
  ledgerPath = getCodexTrustGrantLedgerPath()
): Promise<void> {
  await withFileTransactionLock(ledgerPath, async () => {
    const raw = await readLedgerSource(ledgerPath).catch(() => undefined)
    if (raw === undefined) {
      return
    }
    const file = parseLedgerFile(raw)
    // An identical re-grant during Remove must survive it.
    file.homes[getCodexTrustGrantHomeKey(runtimeHomePath)] = { ...home, generation: randomUUID() }
    await persistLedgerFile(ledgerPath, file)
  })
}

export function removeCodexTrustGrantLedgerHome(runtimeHomePath: string): void {
  const cleanup = activeCleanup.getStore()
  if (!cleanup) {
    throw new Error('Codex trust removal requires a ledger cleanup scope.')
  }
  cleanup.removed.add(getCodexTrustGrantHomeKey(runtimeHomePath))
}

export async function withCodexTrustGrantLedgerCleanup<T>(run: () => Promise<T>): Promise<T> {
  if (activeCleanup.getStore()) {
    return run()
  }
  const ledgerPath = getCodexTrustGrantLedgerPath()
  const snapshot = await readLedgerSource(ledgerPath).then(
    (raw) => ({ raw, file: parseLedgerFile(raw) }),
    () => null
  )
  const cleanup = { ledgerPath, homes: snapshot?.file.homes ?? {}, removed: new Set<string>() }
  try {
    return await activeCleanup.run(cleanup, run)
  } finally {
    const removed = [...cleanup.removed].filter((key) => Object.hasOwn(cleanup.homes, key))
    if (snapshot && removed.length > 0) {
      await withFileTransactionLock(ledgerPath, async () => {
        // Keep the lock short. Any grants made during config cleanup remain in the latest ledger.
        const current = await readLedgerSource(ledgerPath)
        const file = current === snapshot.raw ? snapshot.file : parseLedgerFile(current)
        let changed = false
        for (const key of removed) {
          if (isDeepStrictEqual(file.homes[key], cleanup.homes[key])) {
            delete file.homes[key]
            changed = true
          }
        }
        if (changed) {
          await persistLedgerFile(ledgerPath, file)
        }
      }).catch((error: unknown) => {
        console.warn('[codex-hook-service] failed to prune Codex trust ledger', error)
      })
    }
  }
}

/** Capture only the row needed for this worker request. */
export function captureCodexTrustGrantLedgerHome(
  homePath: string
): { home: CodexTrustGrantLedgerHome | null } | undefined {
  const cleanup = activeCleanup.getStore()
  return cleanup
    ? { home: getCleanupHome(cleanup, getCodexTrustGrantHomeKey(homePath)) }
    : undefined
}

export async function withCapturedCodexTrustGrantLedgerHome<T>(
  homePath: string,
  home: CodexTrustGrantLedgerHome | null,
  run: () => Promise<T>
): Promise<{ value: T; removed: boolean }> {
  const key = getCodexTrustGrantHomeKey(homePath)
  const removed = new Set<string>()
  const value = await activeCleanup.run(
    { ledgerPath: getCodexTrustGrantLedgerPath(), homes: home ? { [key]: home } : {}, removed },
    run
  )
  return { value, removed: removed.has(key) }
}

export function binaryStampsMatch(
  recorded: CodexTrustGrantBinaryStamp | null,
  current: CodexTrustGrantBinaryStamp | null
): boolean {
  if (recorded === null || current === null) {
    // Two unavailable stamps avoid endless re-grants; config and signature checks still apply.
    return recorded === null && current === null
  }
  if (recorded.kind === 'wsl' || current.kind === 'wsl') {
    return (
      recorded.kind === 'wsl' &&
      current.kind === 'wsl' &&
      recorded.distro === current.distro &&
      recorded.path === current.path &&
      recorded.version === current.version
    )
  }
  return (
    recorded.path === current.path &&
    recorded.size === current.size &&
    recorded.mtimeMs === current.mtimeMs
  )
}
