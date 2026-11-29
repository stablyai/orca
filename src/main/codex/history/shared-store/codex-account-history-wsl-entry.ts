import { existsSync, watch } from 'node:fs'
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  listCodexIndexPendingRollouts,
  shareCodexAccountHistory,
  unshareCodexAccountHistory
} from './codex-account-history-links'
import { importCodexHistory } from '../import/codex-history-import'

const RUNNING_PASSES = join(homedir(), '.local', 'share', 'orca', 'codex-history-passes')
const IMPORT_STATE_DIR = join(homedir(), '.local', 'share', 'orca', 'codex-account-history')
const IMPORT_CANCEL_MARKER = (token: string): string => join(IMPORT_STATE_DIR, `cancel-${token}`)

async function processIdentity(pid: number): Promise<string | null> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => null)
  return stat?.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null
}

async function isPassRunning(): Promise<boolean> {
  for (const name of await readdir(RUNNING_PASSES).catch(() => [])) {
    if (!/^\d+$/.test(name)) {
      continue
    }
    const marker = join(RUNNING_PASSES, name)
    const [expected, actual] = await Promise.all([
      readFile(marker, 'utf8').catch(() => null),
      processIdentity(Number(name))
    ])
    if (expected && actual && expected.trim() === actual) {
      return true
    }
    await unlink(marker).catch(() => {})
  }
  return false
}

function printResult(result: string, pendingDir: string, pending: readonly string[] = []): void {
  process.stdout.write(pending.map((name) => `${name}\n`).join(''))
  process.stdout.write(`${JSON.stringify({ result, pendingDir })}\n`)
}

// Runs inside a WSL distro on Orca's pinned Node: `<share|unshare> <account home> <store home>`
// `import <source home> <store home> <token>`, `cancel <store home> <store home> <token>`,
// or `pending <store home> <store home>`.
// Prints each rollout still owed an index row, then `{"result":…,"pendingDir":…}` last.
async function main(): Promise<void> {
  const [mode, home = '', storeHome = '', token = ''] = process.argv.slice(2)
  if (!['share', 'unshare', 'import', 'cancel', 'pending'].includes(mode ?? '')) {
    throw new Error(`Unknown Codex account history mode: ${mode}`)
  }
  if (!home.startsWith('/') || !storeHome.startsWith('/')) {
    throw new Error('Codex account history needs absolute Linux homes')
  }
  const onWarning = (error: unknown): void => {
    console.error(error instanceof Error ? error.message : String(error))
  }
  // Beside the guest's account homes, so it is per store and never inside the user's ~/.codex.
  const pendingDir = join(homedir(), '.local', 'share', 'orca', 'codex-index-pending')
  if (mode === 'pending') {
    printResult('pending', pendingDir, await listCodexIndexPendingRollouts(pendingDir))
    return
  }
  if (mode === 'cancel') {
    if (!token) {
      throw new Error('Codex account history cancellation needs a token')
    }
    await mkdir(IMPORT_STATE_DIR, { recursive: true })
    await writeFile(IMPORT_CANCEL_MARKER(token), '')
    printResult('cancelled', pendingDir)
    return
  }
  if (mode === 'import') {
    if (!token) {
      throw new Error('Codex account history import needs a token')
    }
    await importSource(home, storeHome, pendingDir, token)
    return
  }
  const marker = join(RUNNING_PASSES, String(process.pid))
  await mkdir(RUNNING_PASSES, { recursive: true })
  await writeFile(marker, (await processIdentity(process.pid)) ?? '')
  let result: string
  try {
    if (mode === 'unshare') {
      const complete = await unshareCodexAccountHistory({
        accountHome: home,
        storeHome,
        onWarning
      })
      result = complete ? 'unshared' : 'incomplete'
    } else {
      result = await shareCodexAccountHistory({
        accountHome: home,
        storeHome,
        sqliteHome: storeHome,
        indexPendingDir: pendingDir,
        platform: 'linux',
        onWarning
      })
    }
    printResult(result, pendingDir, await listCodexIndexPendingRollouts(pendingDir))
  } finally {
    await unlink(marker).catch(() => {})
  }
}

async function importSource(
  sourceHome: string,
  storeHome: string,
  pendingDir: string,
  token: string
): Promise<void> {
  await mkdir(IMPORT_STATE_DIR, { recursive: true })
  await mkdir(RUNNING_PASSES, { recursive: true })
  let passRunning = await isPassRunning()
  const cancelMarker = IMPORT_CANCEL_MARKER(token)
  let cancelled = existsSync(cancelMarker)
  const watcher = watch(RUNNING_PASSES, { persistent: false }, () => {
    void isPassRunning().then((running) => {
      passRunning = running
    })
  })
  const cancelWatcher = watch(IMPORT_STATE_DIR, { persistent: false }, (_event, filename) => {
    cancelled ||= filename?.toString() === `cancel-${token}`
  })
  try {
    const copied = await importCodexHistory({
      importHome: sourceHome,
      storeHome,
      ledgerPath: join(IMPORT_STATE_DIR, 'import-ledger.json'),
      indexPendingDir: pendingDir,
      runId: `wsl${process.pid}`,
      isCurrent: () => !passRunning && !(cancelled ||= existsSync(cancelMarker)),
      waitForLaunches: async () => {},
      publish: async (job) => job()
    })
    printResult(
      copied === null || passRunning || cancelled ? 'stopped' : 'imported',
      pendingDir,
      await listCodexIndexPendingRollouts(pendingDir)
    )
  } finally {
    watcher.close()
    cancelWatcher.close()
  }
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
