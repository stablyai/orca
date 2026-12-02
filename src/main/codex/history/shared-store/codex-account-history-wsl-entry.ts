import { homedir } from 'node:os'
import { join } from 'node:path'
import { writeSharedSqliteHome } from './codex-account-sqlite-home-config'
import { readCodexStateDbBackfillPendingState } from '../index/codex-state-db'
import {
  listCodexIndexPendingRollouts,
  shareCodexAccountHistory,
  unshareCodexAccountHistory
} from './codex-account-history-links'

// Runs inside a WSL distro on Orca's pinned Node: `<share|unshare> <account home> <store home>`.
// Prints each rollout still owed an index row, then `{"result":…,"pendingDir":…}` last.
async function main(): Promise<void> {
  const [mode, accountHome = '', storeHome = '', configWriter] = process.argv.slice(2)
  if (mode === 'backfill-state' && accountHome.startsWith('/')) {
    process.stdout.write(readCodexStateDbBackfillPendingState(accountHome))
    return
  }
  if (
    mode === 'sqlite-home' &&
    accountHome.startsWith('/') &&
    (!storeHome || storeHome.startsWith('/'))
  ) {
    await writeSharedSqliteHome(accountHome, storeHome || null)
    return
  }
  // Anything else, such as an older host's `check`, must never share or unshare.
  if (mode !== 'share' && mode !== 'unshare') {
    throw new Error(`Unknown Codex account history mode: ${mode}`)
  }
  if (!accountHome.startsWith('/') || !storeHome.startsWith('/')) {
    throw new Error('Codex account history needs absolute Linux homes')
  }
  const onWarning = (error: unknown): void => {
    console.error(error instanceof Error ? error.message : String(error))
  }
  // Beside the guest's account homes, so it is per store and never inside the user's ~/.codex.
  const pendingDir = join(homedir(), '.local', 'share', 'orca', 'codex-index-pending')
  let sqliteHome: string | null | undefined
  const writeSqliteHome =
    configWriter === 'host-config'
      ? (_accountHome: string, value: string | null): Promise<void> => {
          sqliteHome = value
          return Promise.resolve()
        }
      : undefined
  let result: string
  if (mode === 'unshare') {
    const complete = await unshareCodexAccountHistory({
      accountHome,
      storeHome,
      onWarning,
      writeSqliteHome
    })
    result = complete ? 'unshared' : 'incomplete'
  } else {
    result = await shareCodexAccountHistory({
      accountHome,
      storeHome,
      sqliteHome: storeHome,
      writeSqliteHome,
      indexPendingDir: pendingDir,
      platform: 'linux',
      onWarning
    })
  }
  const pending = await listCodexIndexPendingRollouts(pendingDir)
  process.stdout.write(pending.map((name) => `${name}\n`).join(''))
  process.stdout.write(`${JSON.stringify({ result, pendingDir, sqliteHome })}\n`)
}
void main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 1
})
