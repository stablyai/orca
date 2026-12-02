import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type * as NativeLinuxCredentials from '../../../antigravity/native-linux-credentials'
import {
  agyCredentialPresence,
  type AgyCredentialPresence
} from '../../../antigravity/agy-credential-presence'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'

vi.mock('../../../antigravity/native-file-credentials', () => ({
  antigravityUsesFileStoreAsync: vi.fn(async () => false)
}))

vi.mock('../../../antigravity/native-linux-credentials', async (importOriginal) => {
  const actual = await importOriginal<typeof NativeLinuxCredentials>()
  return {
    ...actual,
    readAntigravityLinuxCredential: vi.fn(async () => {
      throw new actual.AntigravityKeyringToolMissingError(
        'secret-tool',
        'secret-tool is not installed'
      )
    })
  }
})

afterEach(() => {
  vi.restoreAllMocks()
})

it('skips spawning agy on Linux when secret-tool is missing and no token file exists, while preserving default chat presence', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  const home = await mkdtemp(path.join(tmpdir(), 'agy-linux-no-secret-tool-'))
  try {
    const defaultPresence: AgyCredentialPresence = await agyCredentialPresence(home)
    expect(defaultPresence).toBe('present')

    const spawned: string[][] = []
    const limits = await fetchAntigravityRateLimits({
      platform: 'linux',
      now: () => 1_700_000_000_000,
      resolveEnvironment: async () => ({
        PATH: '/usr/bin',
        HOME: home,
        DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus'
      }),
      resolveCommand: async () => '/usr/local/bin/agy',
      runCommand: async (spec) => {
        spawned.push([...(spec.args ?? [])])
        return { code: 0, signal: null, stdout: '', stderr: '', timedOut: false }
      }
    })

    expect(spawned).toEqual([])
    expect(limits.status).toBe('unavailable')
    expect(limits.usageMetadata?.failureKind).toBe('keychain-unavailable')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})
