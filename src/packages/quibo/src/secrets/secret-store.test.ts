import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import type { SecretRef } from '../hub/schema'
import { resolveSecret, type SecretCommandRunner } from './secret-store'

let dir: string
let ref: SecretRef

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'quibo-secret-'))
  const envFile = join(dir, '.env')
  await writeFile(envFile, 'OTHER=no\nAPI_KEY="from-file"\n')
  ref = {
    keychain: { service: 'quibo', account: 'api' },
    fallback: { envFile, key: 'API_KEY' }
  }
})
afterAll(() => rm(dir, { recursive: true, force: true }))

// The real stores are never reached: every call goes through a fake runner.
const answering =
  (code: number, stdout: string): SecretCommandRunner =>
  async () => ({ code, stdout })

describe('secret store', () => {
  it('asks the OS store first, naming the item but passing no secret', async () => {
    const calls: string[][] = []
    const run: SecretCommandRunner = async ({ program, args = [] }) => {
      calls.push([program, ...args])
      return { code: 0, stdout: 'from-store\n' }
    }
    for (const platform of ['darwin', 'linux'] as const) {
      expect(await resolveSecret(ref, 'key', { platform, run })).toBe('from-store')
    }
    expect(calls).toEqual([
      ['/usr/bin/security', 'find-generic-password', '-s', 'quibo', '-a', 'api', '-w'],
      ['secret-tool', 'lookup', 'service', 'quibo', 'account', 'api']
    ])
  })

  it('falls back to the named env file when the store has nothing or fails', async () => {
    const missing = answering(44, 'partial')
    const broken: SecretCommandRunner = async () => {
      throw new Error('spawn secret-tool ENOENT')
    }
    for (const run of [missing, broken]) {
      expect(await resolveSecret(ref, 'key', { platform: 'linux', run })).toBe('from-file')
    }
  })

  it('never carries store output or errors into the failure', async () => {
    const leaky: SecretCommandRunner = async () => {
      throw new Error('s3cret')
    }
    await expect(
      resolveSecret({ keychain: { service: 'quibo' } }, 'key', { platform: 'darwin', run: leaky })
    ).rejects.toThrow(/^No key in keychain item quibo$/)
  })
})
