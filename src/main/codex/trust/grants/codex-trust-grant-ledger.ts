import { randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync } from 'node:fs'
import { lstat, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { renameFileWithWindowsRetryAsync } from '../../../../shared/file-write/windows-retry-file-operations'
import { dirname, join } from 'node:path'
import { writeFileAtomically } from '../../../filesystem/atomic-file-publication'
import { resolveOrcaManagedCodexHomePath } from '../../configuration/homes/codex-home-paths'
import {
  resolveCodexConfigTomlFileMode,
  resolveTomlWritePath
} from '../../configuration/toml/config-toml-atomic-write'
import '../toml/config-toml-trust'
import { normalizeCodexTrustProjectPath as getCodexTrustGrantHomeKey } from '../identity/codex-trust-identity'

// Serialize same-process async ledger updates per target path so concurrent grants keep every home.
const ledgerWriteTailByPath = new Map<string, Promise<void>>()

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
  homes: Record<string, CodexTrustGrantLedgerHome>
}

// Reading grants must not create Orca's managed home.
export function getCodexTrustGrantLedgerPath(): string {
  return join(dirname(resolveOrcaManagedCodexHomePath()), 'trust-grant-ledger.json')
}

function parseLedgerFile(rawLedger: string): CodexTrustGrantLedgerFile {
  const empty: CodexTrustGrantLedgerFile = { version: 1, homes: {} }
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

async function readLedgerFileOrNullAsync(
  ledgerPath: string
): Promise<CodexTrustGrantLedgerFile | null> {
  try {
    return parseLedgerFile(await readFile(ledgerPath, 'utf-8'))
  } catch (error) {
    return isDefinitiveAbsence(error) ? { version: 1, homes: {} } : null
  }
}

async function readLedgerFileAsync(ledgerPath: string): Promise<CodexTrustGrantLedgerFile> {
  return (await readLedgerFileOrNullAsync(ledgerPath)) ?? { version: 1, homes: {} }
}

async function resolveLedgerWritePathAsync(ledgerPath: string): Promise<string> {
  let isSymlink = false
  try {
    isSymlink = (await lstat(ledgerPath)).isSymbolicLink()
  } catch (error) {
    if (!isDefinitiveAbsence(error)) {
      throw error
    }
  }
  return isSymlink ? realpath(ledgerPath) : ledgerPath
}

async function resolveLedgerFileModeAsync(filePath: string): Promise<number> {
  try {
    return (await stat(filePath)).mode & 0o777
  } catch {
    return 0o600
  }
}

async function persistLedgerFileAsync(
  ledgerPath: string,
  file: CodexTrustGrantLedgerFile
): Promise<void> {
  const writePath = await resolveLedgerWritePathAsync(ledgerPath)
  await mkdir(dirname(writePath), { recursive: true, mode: 0o700 })
  const mode = await resolveLedgerFileModeAsync(writePath)
  const tmpPath = `${writePath}.${process.pid}.${randomUUID()}.tmp`
  let renamed = false
  try {
    await writeFile(tmpPath, `${JSON.stringify(file, null, 2)}\n`, { encoding: 'utf-8', mode })
    await renameFileWithWindowsRetryAsync(tmpPath, writePath)
    renamed = true
  } finally {
    if (!renamed) {
      await rm(tmpPath, { force: true }).catch(() => {})
    }
  }
}

/** Read and optionally persist the ledger; unreadable files never overwrite other homes' grants. */
function accessLedgerFileSync(
  ledgerPath: string,
  mutate?: { requireReadable: boolean; apply: (file: CodexTrustGrantLedgerFile) => boolean }
): CodexTrustGrantLedgerFile {
  let observed: CodexTrustGrantLedgerFile | null
  try {
    observed = parseLedgerFile(readFileSync(ledgerPath, 'utf-8'))
  } catch (error) {
    observed = isDefinitiveAbsence(error) ? { version: 1, homes: {} } : null
  }
  const file = observed ?? { version: 1, homes: {} }
  if (!mutate || (mutate.requireReadable && !observed) || !mutate.apply(file)) {
    return file
  }
  const writePath = resolveTomlWritePath(ledgerPath)
  mkdirSync(dirname(writePath), { recursive: true, mode: 0o700 })
  // Atomic single-attempt replacement avoids torn async reads, preserves symlinks/mode, and never blocks main on retries.
  writeFileAtomically(writePath, `${JSON.stringify(file, null, 2)}\n`, {
    mode: resolveCodexConfigTomlFileMode(writePath),
    retry: false
  })
  return file
}

function extractLedgerHome(
  file: CodexTrustGrantLedgerFile,
  runtimeHomePath: string
): CodexTrustGrantLedgerHome | null {
  const home = file.homes[getCodexTrustGrantHomeKey(runtimeHomePath)]
  if (!home || typeof home !== 'object' || Array.isArray(home)) {
    return null
  }
  if (!home.entries || typeof home.entries !== 'object' || Array.isArray(home.entries)) {
    return null
  }
  return home
}

export function readCodexTrustGrantLedgerHome(
  runtimeHomePath: string,
  ledgerPath = getCodexTrustGrantLedgerPath()
): CodexTrustGrantLedgerHome | null {
  return extractLedgerHome(accessLedgerFileSync(ledgerPath), runtimeHomePath)
}

export async function readCodexTrustGrantLedgerHomeAsync(
  runtimeHomePath: string,
  ledgerPath = getCodexTrustGrantLedgerPath()
): Promise<CodexTrustGrantLedgerHome | null> {
  return extractLedgerHome(await readLedgerFileAsync(ledgerPath), runtimeHomePath)
}

export function writeCodexTrustGrantLedgerHome(
  runtimeHomePath: string,
  home: CodexTrustGrantLedgerHome,
  ledgerPath = getCodexTrustGrantLedgerPath()
): void {
  accessLedgerFileSync(ledgerPath, {
    requireReadable: true,
    apply: (file) => {
      file.homes[getCodexTrustGrantHomeKey(runtimeHomePath)] = home
      return true
    }
  })
}

export function writeCodexTrustGrantLedgerHomeAsync(
  runtimeHomePath: string,
  home: CodexTrustGrantLedgerHome,
  ledgerPath = getCodexTrustGrantLedgerPath()
): Promise<void> {
  const key = getCodexTrustGrantHomeKey(ledgerPath)
  const previous = ledgerWriteTailByPath.get(key) ?? Promise.resolve()
  const run = async (): Promise<void> => {
    const file = await readLedgerFileOrNullAsync(ledgerPath)
    if (!file) {
      return
    }
    file.homes[getCodexTrustGrantHomeKey(runtimeHomePath)] = home
    await persistLedgerFileAsync(ledgerPath, file)
  }
  const next = previous.then(run, run)
  const settled = next.catch(() => {})
  ledgerWriteTailByPath.set(key, settled)
  void settled.finally(() => {
    if (ledgerWriteTailByPath.get(key) === settled) {
      ledgerWriteTailByPath.delete(key)
    }
  })
  return next
}

export function removeCodexTrustGrantLedgerHome(
  runtimeHomePath: string,
  ledgerPath = getCodexTrustGrantLedgerPath()
): void {
  accessLedgerFileSync(ledgerPath, {
    requireReadable: false,
    apply: (file) => {
      const homeKey = getCodexTrustGrantHomeKey(runtimeHomePath)
      if (!(homeKey in file.homes)) {
        return false
      }
      delete file.homes[homeKey]
      return true
    }
  })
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
