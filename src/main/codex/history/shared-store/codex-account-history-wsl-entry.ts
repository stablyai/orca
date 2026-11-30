import { mkdir, rm } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { finished } from 'node:stream/promises'
import { setImmediate as nextIoTurn } from 'node:timers/promises'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import {
  listCodexIndexPendingRollouts,
  shareCodexAccountHistory,
  unshareCodexAccountHistory
} from './codex-account-history-links'
import { importCodexHistory } from '../import/codex-history-import'
import { CodexHistoryGuestLock } from './codex-history-guest-lock'
import { WslCodexHistoryImportLedger } from './wsl-codex-history-import-ledger'

const ORCA_STATE = join(homedir(), '.local', 'share', 'orca')
const IMPORT_STATE = join(ORCA_STATE, 'codex-account-history')
const PENDING_DIR = join(ORCA_STATE, 'codex-index-pending')
const PUBLICATION_WAIT_MS = 2_000
// Concurrent account transitions share the launch helper's existing ten-minute budget.
const FOREGROUND_WAIT_MS = 9 * 60_000
const FOREGROUND_CHECK_MS = 100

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

async function serveHealBatch(): Promise<void> {
  const foreground = new CodexHistoryGuestLock(join(IMPORT_STATE, 'foreground.sqlite'))
  const lines = createInterface({ input: process.stdin })
  let check: ReturnType<typeof setInterval> | undefined
  try {
    if ((await foreground.run(async () => true)) === null) {
      process.stdout.write('preempt\n')
      return
    }
    const yieldForLaunch = async (): Promise<void> => {
      if ((await foreground.run(async () => true)) === null) {
        clearInterval(check)
        process.stdout.write('preempt\n')
      }
    }
    check = setInterval(() => {
      void yieldForLaunch().catch(() => {
        clearInterval(check)
        process.stdout.write('preempt\n')
      })
    }, FOREGROUND_CHECK_MS)
    process.stdout.write('ready\n')
    for await (const line of lines) {
      const names: unknown = JSON.parse(line)
      if (Array.isArray(names)) {
        await clearMarkers(names)
      }
    }
  } finally {
    clearInterval(check)
    lines.close()
    process.stdin.destroy()
    foreground.close()
  }
}

async function runPublicationPass(
  publication: CodexHistoryGuestLock,
  mode: string | undefined,
  home: string,
  storeHome: string
): Promise<void | null> {
  if (mode !== 'share' && mode !== 'unshare') {
    return publication.run(() => runMetadataPass(mode, home, storeHome))
  }
  const foreground = new CodexHistoryGuestLock(
    join(IMPORT_STATE, 'foreground.sqlite'),
    FOREGROUND_WAIT_MS
  )
  try {
    return await foreground.run(() => publication.run(() => runMetadataPass(mode, home, storeHome)))
  } finally {
    foreground.close()
  }
}

// Runs on pinned Node in the guest. Import and healing receive stdin EOF if the owner dies.
async function main(): Promise<void> {
  const [mode, home = '', storeHome = ''] = process.argv.slice(2)
  if (!home.startsWith('/') || !storeHome.startsWith('/')) {
    throw new Error('Codex account history needs absolute Linux homes')
  }
  const ended =
    mode === 'import' ? finished(process.stdin, { cleanup: true }).catch(() => {}) : null
  if (ended) {
    process.stdin.resume()
  }
  try {
    await mkdir(IMPORT_STATE, { recursive: true })
    const publication = new CodexHistoryGuestLock(
      join(IMPORT_STATE, 'publication.sqlite'),
      mode === 'heal' || mode === 'pending' ? 0 : PUBLICATION_WAIT_MS
    )
    try {
      if (mode === 'import' && ended) {
        await importSource(home, storeHome, publication, ended)
      } else {
        const result = await runPublicationPass(publication, mode, home, storeHome)
        if (result === null) {
          process.exitCode = 75
        }
      }
    } finally {
      publication.close()
    }
  } finally {
    if (ended) {
      process.stdin.destroy()
    }
  }
}

async function runMetadataPass(
  mode: string | undefined,
  home: string,
  storeHome: string
): Promise<void> {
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
      await serveHealBatch()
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
  ended: Promise<void>
): Promise<void> {
  let cancelled = process.stdin.readableEnded || process.stdin.destroyed
  void ended.then(() => {
    cancelled = true
  })
  const importLock = new CodexHistoryGuestLock(join(IMPORT_STATE, 'import.sqlite'))
  try {
    const copied = await importLock.run(async () => {
      const foreground = new CodexHistoryGuestLock(join(IMPORT_STATE, 'foreground.sqlite'))
      const ledgerPath = join(IMPORT_STATE, 'import-ledger.json')
      const withPublication = <T>(job: () => Promise<T>): Promise<T | null> =>
        foreground.run(() => publication.run(job))
      try {
        // Give an active heal one chance to yield before opening the source.
        const available = await withPublication(async () => true)
        await nextIoTurn()
        if (available === null || cancelled) {
          return null
        }
        const ledgerStorage = new WslCodexHistoryImportLedger(IMPORT_STATE, ledgerPath)
        try {
          return await importCodexHistory({
            importHome: sourceHome,
            storeHome,
            ledgerPath,
            ledgerStorage,
            indexPendingDir: PENDING_DIR,
            runId: `wsl${process.pid}`,
            isCurrent: () => !cancelled,
            waitForLaunches: async () => {},
            publish: async (job) => {
              const result = await withPublication(async () => {
                // EOF may have arrived while SQLite waited for the previous owner.
                await nextIoTurn()
                return job()
              })
              if (result === null) {
                cancelled = true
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
    await publication.run(() => printResult(copied === null || cancelled ? 'stopped' : 'imported'))
  } finally {
    importLock.close()
  }
}

void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
