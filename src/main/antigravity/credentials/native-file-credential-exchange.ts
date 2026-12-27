import { mkdir, rm, rmdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { bestEffortFsyncDirectory } from '../../../shared/secure-storage/secure-file-async-write'
import { stageCredentialFile } from '../../credentials/credential-file-io'
import { ANTIGRAVITY_CREDENTIAL_CONFLICT, markPublishedError } from './native-file-credential-stage'

const MV = '/usr/bin/mv'
let exchangeSupport: Promise<boolean> | undefined

export function supportsAntigravityCredentialExchange(): Promise<boolean> {
  exchangeSupport ??= runProcess({
    program: MV,
    args: ['--help'],
    timeoutMs: 2_000,
    maxOutputBytes: 64 * 1024,
    killOnOutputLimit: true
  })
    .then(
      ({ code, stdout, timedOut, outputTruncated }) =>
        code === 0 &&
        !timedOut &&
        !outputTruncated &&
        stdout.includes('--exchange') &&
        stdout.includes('--no-copy')
    )
    .catch(() => false)
  return exchangeSupport
}

export async function exchangeAntigravityCredential(
  path: string,
  contents: string,
  expected: string | null,
  beforeWrite: () => void,
  readCredential: (path: string) => Promise<string | null>
): Promise<void> {
  if (!(await supportsAntigravityCredentialExchange())) {
    throw new Error('Automatic Antigravity switching requires credential file exchange support.')
  }
  const recovery = `${path}.orca-swap`
  const staged = join(recovery, 'token')
  await mkdir(recovery, { mode: 0o700 })
  let keep = false
  try {
    await stageCredentialFile(staged, contents, { durable: true })
    await bestEffortFsyncDirectory(dirname(path))
    if ((await readCredential(path)) !== expected) {
      throw new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
    }
    beforeWrite()
    // The exchange preserves the inode actually replaced, even if a standalone login won the race.
    keep = true
    const args = ['--exchange', '--no-copy', '-T', '--', staged, path]
    const result = await runProcess({ program: MV, args, timeoutMs: 2_000 }).catch(() => null)
    const [displaced, installed] = await Promise.all([staged, path].map(readCredential)).finally(
      () => Promise.all([dirname(path), recovery].map(bestEffortFsyncDirectory))
    )
    const verified = result?.code === 0 && displaced === expected && installed === contents
    keep = !verified && displaced !== contents
    if (!verified) {
      const error = new Error(ANTIGRAVITY_CREDENTIAL_CONFLICT)
      throw keep ? markPublishedError(error) : error
    }
  } finally {
    if (!keep) {
      await rm(staged, { force: true })
      await rmdir(recovery)
    }
  }
}
