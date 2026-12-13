import { createHash } from 'node:crypto'
import { chmod, mkdir, readdir } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { lock } from '../../shared/filesystem/file-lock'
import { botToolCredentialsPath } from './bot-tool-credentials'

export function botToolOAuthRefreshPath(folder: string, credentialId: string): string {
  const credentials = botToolCredentialsPath(folder)
  const id = createHash('sha256').update(credentialId).digest('hex')
  return join(dirname(credentials), 'locks', `${basename(credentials)}.refresh-${id}`)
}

// Acquired inside the credential transaction, before spending a rotating token. Different tools
// have independent leases, while a move checks every lease for the home under that transaction.
export async function beginBotToolOAuthRefresh(
  folder: string,
  credentialId: string
): Promise<() => Promise<void>> {
  const path = botToolOAuthRefreshPath(folder, credentialId)
  await mkdir(dirname(path), { recursive: true, mode: 0o700 })
  await chmod(dirname(path), 0o700)
  return lock(path, { realpath: false, retries: 0 })
}

export async function assertBotToolOAuthRefreshIdle(folder: string): Promise<void> {
  const credentials = botToolCredentialsPath(folder)
  const directory = join(dirname(credentials), 'locks')
  let names: string[]
  try {
    names = await readdir(directory)
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return
    }
    throw error
  }
  for (const name of names) {
    if (!name.startsWith(`${basename(credentials)}.refresh-`) || !name.endsWith('.lock')) {
      continue
    }
    let release: () => Promise<void>
    try {
      // Let the shared lock implementation distinguish a live lease from a crashed process.
      release = await lock(join(directory, name.slice(0, -5)), { realpath: false, retries: 0 })
    } catch (error) {
      throw new Error(
        'A tool token refresh is still running. Try moving this home again when it finishes.',
        { cause: error }
      )
    }
    await release()
  }
}
