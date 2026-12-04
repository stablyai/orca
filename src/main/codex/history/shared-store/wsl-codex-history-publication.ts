import { readdir, rm, utimes } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { setImmediate as nextIoTurn, setTimeout as delay } from 'node:timers/promises'
import { isDefinitiveAbsence } from '../../../../shared/errors/definitive-filesystem-absence'
import { openDirectory } from '../../../../shared/open-directory'
import { PROVIDER_SUPERVISOR_MAX_STOP_MS } from '../../../provider-process/provider-process-supervisor'
import { shareCodexAccountHistory, unshareCodexAccountHistory } from './codex-account-history-links'
import { isSharedDirectoryName } from './codex-account-history-fastpath'
import { hasExpectedSharedSqliteHome } from './codex-account-sqlite-home-config'
import { importCodexHistory } from '../import/codex-history-import'
import { CodexHistoryGuestLock } from './codex-history-guest-lock'
import { WslCodexHistoryImportLedger } from './wsl-codex-history-import-ledger'
import { WSL_HISTORY_FRAME_BYTES, type WslHistoryResult } from './wsl-codex-history-protocol'

const ORCA_STATE = join(homedir(), '.local', 'share', 'orca')
export const IMPORT_STATE = join(ORCA_STATE, 'codex-account-history')
export const FOREGROUND_DB = join(IMPORT_STATE, 'foreground.sqlite')
const PENDING_DIR = join(ORCA_STATE, 'codex-index-pending')
export const PUBLICATION_DB = join(IMPORT_STATE, 'publication.sqlite')
const PUBLICATION_WAIT_MS = 2_000
const FOREGROUND_PUBLICATION_WAIT_MS = PROVIDER_SUPERVISOR_MAX_STOP_MS + PUBLICATION_WAIT_MS
// Concurrent account transitions share the launch helper's existing ten-minute budget.
const FOREGROUND_WAIT_MS = 9 * 60_000
const FOREGROUND_LOCK_WAIT_MS = 100

async function runPriorityPublication<T>(
  publication: CodexHistoryGuestLock,
  signal: AbortSignal,
  job: () => Promise<T>,
  timeoutMs = PUBLICATION_WAIT_MS
): Promise<T | null> {
  const run = () =>
    publication.run(async () => {
      // Give queued EOF a chance to revoke publication after any lock wait.
      await nextIoTurn()
      signal.throwIfAborted()
      return job()
    })
  const immediate = await run()
  if (immediate !== null) {
    return immediate
  }
  // Notify the current healer only when it is in the way. The foreground lock remains authoritative.
  const now = new Date()
  await utimes(FOREGROUND_DB, now, now)
  const deadline = performance.now() + timeoutMs
  for (let waitMs = 10; performance.now() < deadline; waitMs = Math.min(waitMs * 2, 150)) {
    await delay(waitMs, undefined, { signal })
    const next = await run()
    if (next !== null) {
      return next
    }
  }
  return null
}

export async function pendingResult(
  result: string,
  signal: AbortSignal
): Promise<WslHistoryResult> {
  signal.throwIfAborted()
  const dir = await openMarkerDirectory()
  const pending: string[] = []
  if (!dir) {
    return { result, pending }
  }
  let bytes = 1024
  for await (const entry of dir) {
    signal.throwIfAborted()
    if (!entry.isFile() || !entry.name.startsWith('rollout-')) {
      continue
    }
    bytes += Buffer.byteLength(JSON.stringify(entry.name)) + 1
    if (bytes >= WSL_HISTORY_FRAME_BYTES) {
      return { result, pending, pendingIncomplete: true }
    }
    pending.push(entry.name)
  }
  return { result, pending }
}

function openMarkerDirectory() {
  return openDirectory(PENDING_DIR).catch((error: unknown) => {
    if (isDefinitiveAbsence(error)) {
      return null
    }
    throw error
  })
}

export async function hasMarkers(): Promise<boolean> {
  const dir = await openMarkerDirectory()
  if (!dir) {
    return false
  }
  try {
    return (await dir.read()) !== null
  } finally {
    await dir.close()
  }
}

export async function clearMarkers(names: readonly unknown[], signal: AbortSignal): Promise<void> {
  for (const name of names) {
    signal.throwIfAborted()
    if (typeof name === 'string' && name.startsWith('rollout-') && basename(name) === name) {
      await rm(join(PENDING_DIR, name), { force: true })
    }
  }
}

export async function runPublicationPass(
  publication: CodexHistoryGuestLock,
  mode: 'share' | 'unshare',
  home: string,
  storeHome: string,
  signal: AbortSignal
): Promise<WslHistoryResult | null> {
  const foreground = new CodexHistoryGuestLock(FOREGROUND_DB, FOREGROUND_LOCK_WAIT_MS)
  const expiresAt = Date.now() + FOREGROUND_WAIT_MS
  try {
    do {
      const result = await foreground.run(async () => {
        return {
          applied: await runPriorityPublication(
            publication,
            signal,
            () => runMetadataPass(mode, home, storeHome, signal),
            Math.min(FOREGROUND_PUBLICATION_WAIT_MS, Math.max(0, expiresAt - Date.now()))
          )
        }
      })
      if (result !== null) {
        return result.applied
      }
      await nextIoTurn()
    } while (!signal.aborted && Date.now() < expiresAt)
    return null
  } finally {
    foreground.close()
  }
}

async function runMetadataPass(
  mode: 'share' | 'unshare',
  home: string,
  storeHome: string,
  signal: AbortSignal
): Promise<WslHistoryResult> {
  signal.throwIfAborted()
  const onWarning = (error: unknown): void => {
    console.error(error instanceof Error ? error.message : String(error))
  }
  if (mode === 'unshare') {
    const complete = await unshareCodexAccountHistory({ accountHome: home, storeHome, onWarning })
    return pendingResult(
      complete && (await isPrivateAccountHistory(home)) ? 'unshared' : 'incomplete',
      signal
    )
  }
  const result = await shareCodexAccountHistory({
    accountHome: home,
    storeHome,
    sqliteHome: storeHome,
    indexPendingDir: PENDING_DIR,
    platform: 'linux',
    onWarning
  })
  return pendingResult(result, signal)
}

async function isPrivateAccountHistory(home: string): Promise<boolean> {
  // Match unshare's scope, including dangling links that might resolve again on the next import.
  const entries = await readdir(home, { withFileTypes: true })
  return (
    !entries.some(
      (entry) =>
        entry.isSymbolicLink() &&
        isSharedDirectoryName(entry.name) &&
        !entry.name.endsWith('-locks')
    ) && (await hasExpectedSharedSqliteHome(home, null))
  )
}

export async function importSource(
  sourceHome: string,
  storeHome: string,
  publication: CodexHistoryGuestLock,
  owner: AbortSignal
): Promise<WslHistoryResult> {
  const contention = new AbortController()
  const signal = AbortSignal.any([owner, contention.signal])
  const importLock = new CodexHistoryGuestLock(join(IMPORT_STATE, 'import.sqlite'))
  try {
    const copied = await importLock.run(async () => {
      const foreground = new CodexHistoryGuestLock(FOREGROUND_DB, FOREGROUND_LOCK_WAIT_MS)
      const ledgerPath = join(IMPORT_STATE, 'import-ledger.json')
      const withPublication = <T>(job: () => Promise<T>): Promise<T | null> =>
        foreground.run(() => runPriorityPublication(publication, signal, job))
      try {
        // Give an active heal one chance to yield before opening the source.
        const available = await withPublication(async () => true)
        await nextIoTurn()
        if (available === null || signal.aborted) {
          return null
        }
        const ledgerStorage = await WslCodexHistoryImportLedger.open(IMPORT_STATE, ledgerPath)
        try {
          return await importCodexHistory({
            importHome: sourceHome,
            storeHome,
            ledgerPath,
            ledgerStorage,
            signal,
            indexPendingDir: PENDING_DIR,
            runId: `wsl${process.pid}`,
            reportImported: console.error,
            isCurrent: () => !signal.aborted,
            waitForLaunches: async () => {},
            publish: async (job) => {
              const result = await withPublication(job)
              if (result === null) {
                contention.abort()
                return 'refused'
              }
              return result
            }
          })
        } finally {
          ledgerStorage.close()
        }
      } finally {
        foreground.close()
      }
    })
    const result = copied === null || signal.aborted ? 'stopped' : 'imported'
    if (owner.aborted) {
      return { result, pendingIncomplete: true }
    }
    return (
      (await publication.run(() => pendingResult(result, owner))) ?? {
        result,
        pendingIncomplete: true
      }
    )
  } finally {
    importLock.close()
  }
}
