import { mkdir } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import {
  listCodexIndexPendingRollouts,
  shareCodexAccountHistory,
  unshareCodexAccountHistory
} from './codex-account-history-links'
import { importCodexHistory } from '../import/codex-history-import'
import { withCodexHistoryPublicationLock } from './codex-history-guest-lock'

const IMPORT_STATE_DIR = join(homedir(), '.local', 'share', 'orca', 'codex-account-history')

function printResult(result: string, pendingDir: string, pending: readonly string[] = []): void {
  process.stdout.write(pending.map((name) => `${name}\n`).join(''))
  process.stdout.write(`${JSON.stringify({ result, pendingDir })}\n`)
}

// Runs inside a WSL distro on Orca's pinned Node: `<share|unshare> <account home> <store home>`
// `import <source home> <store home>` keeps stdin open; EOF is cancellation.
// Prints each rollout still owed an index row, then `{"result":…,"pendingDir":…}` last.
async function main(): Promise<void> {
  const [mode, home = '', storeHome = ''] = process.argv.slice(2)
  if (!['share', 'unshare', 'import', 'pending'].includes(mode ?? '')) {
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
  if (mode === 'import') {
    await importSource(home, storeHome, pendingDir)
    return
  }
  const result = await withCodexHistoryPublicationLock(storeHome, async () => {
    if (mode === 'unshare') {
      const complete = await unshareCodexAccountHistory({
        accountHome: home,
        storeHome,
        onWarning
      })
      return complete ? 'unshared' : 'incomplete'
    } else {
      return shareCodexAccountHistory({
        accountHome: home,
        storeHome,
        sqliteHome: storeHome,
        indexPendingDir: pendingDir,
        platform: 'linux',
        onWarning
      })
    }
  })
  if (result === null) {
    throw new Error('Codex account history publication lock is busy')
  }
  printResult(result, pendingDir, await listCodexIndexPendingRollouts(pendingDir))
}

async function importSource(
  sourceHome: string,
  storeHome: string,
  pendingDir: string
): Promise<void> {
  await mkdir(IMPORT_STATE_DIR, { recursive: true })
  let cancelled = false
  process.stdin.on('data', () => (cancelled = true))
  process.stdin.on('end', () => (cancelled = true))
  process.stdin.on('close', () => (cancelled = true))
  process.stdin.resume()
  const copied = await importCodexHistory({
    importHome: sourceHome,
    storeHome,
    ledgerPath: join(IMPORT_STATE_DIR, 'import-ledger.json'),
    indexPendingDir: pendingDir,
    runId: `wsl${process.pid}`,
    isCurrent: () => !cancelled,
    waitForLaunches: async () => {},
    publish: async (job) => (await withCodexHistoryPublicationLock(storeHome, job)) ?? 'refused'
  })
  printResult(
    copied === null || cancelled ? 'stopped' : 'imported',
    pendingDir,
    await listCodexIndexPendingRollouts(pendingDir)
  )
  process.stdin.destroy()
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
