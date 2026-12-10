import { dirname, join } from 'node:path'
import { lstat, mkdir } from 'node:fs/promises'
import { isSafeOwnedDirectory } from '../../shared/secure-storage/owned-private-directory'
import { defaultHostTerminalLedgerDir } from '../daemon/admission/host-terminal-ledger'

export type HeavyCommandPaths = {
  directory: string
  database: string
  policy: string | null
}

export async function ensureHeavyCommandDirectory(path: string): Promise<void> {
  await mkdir(path, { recursive: true, mode: 0o700 })
  if (!isSafeOwnedDirectory(await lstat(path))) {
    throw new Error('The host command queue directory is not private')
  }
}

export function heavyCommandPaths(): HeavyCommandPaths {
  const ledger = defaultHostTerminalLedgerDir()
  if (ledger === null) {
    throw new Error('This host could not identify its shared command queue')
  }
  const directory = join(process.platform === 'win32' ? ledger : dirname(ledger), 'heavy-commands')
  return {
    directory,
    database: join(directory, 'queue.sqlite'),
    policy: null
  }
}
