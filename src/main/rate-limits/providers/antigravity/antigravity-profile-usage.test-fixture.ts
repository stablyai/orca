import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { vi, onTestFinished } from 'vitest'
import * as accountsStore from '../../../antigravity/profiles/antigravity-profile-accounts'
import * as roots from '../../../orca-profiles/profile-storage-paths'
import * as gate from '../../../../shared/shell/launch/agents/agy-shell-function'
import { credential } from '../../../antigravity/native-account-test-fixtures'
import { okUsageEnvelope } from './antigravity-usage-fetcher.test-fixture'
import type { HostAntigravityRunner } from './antigravity-usage-host-program'

export const host = { runtime: 'host', wslDistro: null } as const
export const output = (stdout = okUsageEnvelope()) => ({
  stdout,
  stderr: '',
  code: 0,
  signal: null,
  timedOut: false
})
export async function profiles(size = 1) {
  const data = await mkdtemp(join(tmpdir(), 'agy-usage-'))
  onTestFinished(async () => {
    vi.restoreAllMocks()
    await rm(data, { recursive: true, force: true })
  })
  vi.spyOn(roots, 'getProfileUserDataPath').mockReturnValue(data)
  vi.spyOn(gate, 'agyProfileRoutingEnabled').mockReturnValue(true)
  const verify = vi
    .spyOn(accountsStore, 'verifyProfileIdentity')
    .mockImplementation(async (token) => {
      const subject = token.startsWith('a') ? token : 'a0'
      return { subject, email: null, issuer: 'https://accounts.google.com' }
    })
  const root = join(data, 'antigravity-profiles')
  const grant = createHash('sha256').update('refresh-1').digest('hex')
  const accounts = Array.from({ length: size }, (_, i) => ({
    id: `a${i}`,
    subject: `a${i}`,
    email: null,
    createdAt: 1,
    updatedAt: 1,
    authMethod: 'consumer',
    needsReauth: false,
    grant
  }))
  const token = (id: string) => join(root, id, 'antigravity-cli', 'antigravity-oauth-token')
  for (const { id } of accounts) {
    await mkdir(join(root, id, 'antigravity-cli'), { recursive: true, mode: 0o700 })
    await writeFile(token(id), credential(id).replace('synthetic-1', id), { mode: 0o600 })
  }
  const select = (selectedAccountId: string | null, revision: string) =>
    writeFile(
      join(root, '.accounts.json'),
      JSON.stringify({ accounts, selectedAccountId, revision }),
      { mode: 0o600 }
    )
  await select('a0', 'initial')
  const runner: HostAntigravityRunner & { verifiedVersion: string } = {
    homePath: data,
    program: process.execPath,
    env: { AGY_ADC_AUTH: '1' },
    platform: 'linux',
    run: async () => output(),
    verifyVersion: async () => ({ supported: true, version: '1.5.22' }),
    verifiedVersion: '1.5.22'
  }
  return { root, data, select, token, runner, verify, accounts }
}
