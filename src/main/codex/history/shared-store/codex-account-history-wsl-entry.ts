import { watch } from 'node:fs'
import { mkdir, rm, utimes } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { setImmediate as nextIoTurn, setTimeout as delay } from 'node:timers/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { errnoCodeOrUnknown } from '../../../../shared/errors/errno-code'
import {
  listCodexIndexPendingRollouts,
  shareCodexAccountHistory,
  unshareCodexAccountHistory
} from './codex-account-history-links'
import { importCodexHistory } from '../import/codex-history-import'
import { CodexHistoryGuestLock } from './codex-history-guest-lock'
import { WslCodexHistoryImportLedger } from './wsl-codex-history-import-ledger'
import { watchWslHistoryOwner } from './wsl-codex-history-owner'

const ORCA_STATE = join(homedir(), '.local', 'share', 'orca')
const IMPORT_STATE = join(ORCA_STATE, 'codex-account-history')
const FOREGROUND_DB = join(IMPORT_STATE, 'foreground.sqlite')
const PENDING_DIR = join(ORCA_STATE, 'codex-index-pending')
const PUBLICATION_WAIT_MS = 2_000
// Concurrent account transitions share the launch helper's existing ten-minute budget.
const FOREGROUND_WAIT_MS = 9 * 60_000
const FOREGROUND_LOCK_WAIT_MS = 100
const WATCH_LIMIT_ERRORS = new Set(['ENOSPC', 'EMFILE', 'ENFILE'])

async function runPriorityPublication<T>(
  publication: CodexHistoryGuestLock,
  signal: AbortSignal,
  job: () => Promise<T>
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
  const deadline = performance.now() + PUBLICATION_WAIT_MS
  for (let waitMs = 10; performance.now() < deadline; waitMs = Math.min(waitMs * 2, 150)) {
    await delay(waitMs, undefined, { signal })
    const next = await run()
    if (next !== null) {
      return next
    }
  }
  return null
}

async function printResult(result: string): Promise<void> {
  const pending = await listCodexIndexPendingRollouts(PENDING_DIR)
  process.stdout.write(pending.map((name) => `${name}\n`).join(''))
  process.stdout.write(`${JSON.stringify({ result })}\n`)
}

async function clearMarkers(names: readonly unknown[]): Promise<void> {
  for (const name of names) {
    if (typeof name === 'string' && name.startsWith('rollout-') && basename(name) === name) {
      await rm(join(PENDING_DIR, name), { force: true })
    }
  }
}

function watchHealPreemption(signal: AbortSignal, preempt: () => void) {
  try {
    const watcher = watch(FOREGROUND_DB, { signal }, preempt)
    watcher.on('error', (error) => {
      if (!WATCH_LIMIT_ERRORS.has(errnoCodeOrUnknown(error))) {
        preempt()
      }
      watcher.close()
    })
    return watcher
  } catch (error) {
    if (!WATCH_LIMIT_ERRORS.has(errnoCodeOrUnknown(error))) {
      throw error
    }
    // The batch can still release publication ownership normally without a wake signal.
    return undefined
  }
}

async function serveHealBatch(signal: AbortSignal): Promise<void> {
  const foreground = new CodexHistoryGuestLock(FOREGROUND_DB)
  const lines = createInterface({ input: process.stdin })
  try {
    signal.throwIfAborted()
    let preempted = false
    const preempt = (): void => {
      if (!preempted && !signal.aborted) {
        preempted = true
        process.stdout.write('preempt\n')
      }
    }
    const watcher = watchHealPreemption(signal, preempt)
    try {
      if ((await foreground.run(async () => true)) === null || preempted) {
        preempt()
        return
      }
      process.stdout.write('ready\n')
      for await (const line of lines) {
        const names: unknown = JSON.parse(line)
        if (Array.isArray(names)) {
          await clearMarkers(names)
        }
      }
    } finally {
      watcher?.close()
    }
  } finally {
    lines.close()
    foreground.close()
  }
}

async function runPublicationPass(
  publication: CodexHistoryGuestLock,
  mode: string,
  home: string,
  storeHome: string,
  signal: AbortSignal
): Promise<void | null> {
  if (mode !== 'share' && mode !== 'unshare') {
    return publication.run(() => runMetadataPass(mode, home, storeHome, signal))
  }
  const foreground = new CodexHistoryGuestLock(FOREGROUND_DB, FOREGROUND_LOCK_WAIT_MS)
  const expiresAt = Date.now() + FOREGROUND_WAIT_MS
  try {
    do {
      const result = await foreground.run(async () => {
        const applied = await runPriorityPublication(publication, signal, async () => {
          await runMetadataPass(mode, home, storeHome, signal)
          return true
        })
        return applied ?? false
      })
      if (result !== null) {
        return result ? undefined : null
      }
      await nextIoTurn()
    } while (!signal.aborted && Date.now() < expiresAt)
    return null
  } finally {
    foreground.close()
  }
}

// Runs on pinned Node in the guest. Import and healing receive stdin EOF if the owner dies.
async function main(): Promise<void> {
  const [mode = '', home = '', storeHome = ''] = process.argv.slice(2)
  if (!home.startsWith('/') || !storeHome.startsWith('/')) {
    throw new Error('Codex account history needs absolute Linux homes')
  }
  const owner = watchWslHistoryOwner()
  try {
    await mkdir(IMPORT_STATE, { recursive: true })
    const publication = new CodexHistoryGuestLock(join(IMPORT_STATE, 'publication.sqlite'))
    try {
      if (mode === 'import') {
        await importSource(home, storeHome, publication, owner.signal)
      } else {
        const result = await runPublicationPass(publication, mode, home, storeHome, owner.signal)
        if (result === null) {
          process.exitCode = 75
        }
      }
    } finally {
      publication.close()
    }
  } finally {
    owner.release()
  }
}

async function runMetadataPass(
  mode: string,
  home: string,
  storeHome: string,
  signal: AbortSignal
): Promise<void> {
  signal.throwIfAborted()
  const onWarning = (error: unknown): void => {
    console.error(error instanceof Error ? error.message : String(error))
  }
  switch (mode) {
    case 'unshare': {
      const complete = await unshareCodexAccountHistory({ accountHome: home, storeHome, onWarning })
      await printResult(complete ? 'unshared' : 'incomplete')
      break
    }
    case 'share': {
      const result = await shareCodexAccountHistory({
        accountHome: home,
        storeHome,
        sqliteHome: storeHome,
        indexPendingDir: PENDING_DIR,
        platform: 'linux',
        onWarning
      })
      await printResult(result)
      break
    }
    case 'pending':
      await printResult('pending')
      break
    case 'heal': {
      await serveHealBatch(signal)
      break
    }
    default:
      throw new Error(`Unknown Codex account history mode: ${mode}`)
  }
}

async function importSource(
  sourceHome: string,
  storeHome: string,
  publication: CodexHistoryGuestLock,
  owner: AbortSignal
): Promise<void> {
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
    if ((await publication.run(() => printResult(result))) === null) {
      process.stdout.write(`${JSON.stringify({ result, pendingIncomplete: true })}\n`)
    }
  } finally {
    importLock.close()
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
