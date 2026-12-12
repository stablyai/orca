import { chmod, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import * as nativeLinuxCredentials from '../../../antigravity/native-linux-credentials'
import {
  agyCredentialPresence,
  type AgyCredentialPresence
} from '../../../antigravity/agy-credential-presence'
import { getProviderUsageErrorMessage } from '../../../../shared/agent-usage/status-copy/usage-error-copy'
import { fetchAntigravityRateLimits } from './antigravity-usage-fetcher'

vi.mock('../../../antigravity/native-file-credentials', () => ({
  antigravityUsesFileStoreAsync: vi.fn(async () => false)
}))

afterEach(() => {
  vi.clearAllMocks()
  vi.restoreAllMocks()
})

it('skips spawning agy on Linux with missing secret-tool guidance (not locked-keyring copy) while preserving default chat presence', async () => {
  vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
  vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockImplementation(
    async () => {
      throw new nativeLinuxCredentials.AntigravityKeyringToolMissingError(
        'secret-tool',
        'secret-tool is not installed'
      )
    }
  )
  const home = await mkdtemp(path.join(tmpdir(), 'agy-linux-no-secret-tool-'))
  try {
    const defaultPresence: AgyCredentialPresence = await agyCredentialPresence(home)
    expect(defaultPresence).toBe('present')

    const confirmedPresence: AgyCredentialPresence = await agyCredentialPresence(home, {
      requireConfirmedCredentials: true
    })
    expect(confirmedPresence).toBe('keyring-tool-missing')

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
    expect(limits.error).toContain('secret-tool')
    expect(limits.error).toContain('libsecret-tools')
    expect(limits.error).not.toMatch(/locked|unlock/i)
    // User-facing formatter must preserve the missing-tool guidance rather than collapsing it to generic auth copy.
    expect(getProviderUsageErrorMessage(limits, (_key, fallback) => fallback)).toBe(limits.error)

    // When a token file exists alongside missing secret-tool, confirmed presence succeeds.
    const tokenDir = path.join(home, '.gemini', 'antigravity-cli')
    await mkdir(tokenDir, { recursive: true })
    await writeFile(path.join(tokenDir, 'antigravity-oauth-token'), '{}')
    expect(await agyCredentialPresence(home, { requireConfirmedCredentials: true })).toBe('present')
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32')(
  'terminates a real slow host credential subprocess immediately when the fetch AbortSignal fires',
  async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    const root = await mkdtemp(path.join(tmpdir(), 'agy-host-abort-'))
    const originalPath = process.env.PATH
    try {
      const binDir = path.join(root, 'bin')
      const markerFile = path.join(root, 'gdbus-started')
      const gdbusPath = path.join(binDir, 'gdbus')
      await mkdir(binDir, { recursive: true })
      await writeFile(
        gdbusPath,
        `#!/bin/sh\nprintf started > "${markerFile}"\nexec sleep 30\n`,
        'utf8'
      )
      await chmod(gdbusPath, 0o755)
      process.env.PATH = `${binDir}:${originalPath ?? ''}`

      const controller = new AbortController()
      const pending = fetchAntigravityRateLimits({
        platform: 'linux',
        signal: controller.signal,
        now: () => 1_700_000_000_000,
        resolveEnvironment: async () => ({
          PATH: process.env.PATH ?? binDir,
          HOME: root,
          DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus'
        }),
        resolveCommand: async () => '/usr/local/bin/agy',
        runCommand: async () => {
          throw new Error('agy should not be spawned after abort')
        }
      })

      await vi.waitFor(async () => {
        await expect(stat(markerFile)).resolves.toBeDefined()
      })
      controller.abort()

      const limits = await pending
      expect(limits.status).toBe('unavailable')
      expect(limits.usageMetadata?.failureKind).toBe('usage-unavailable')
      expect(limits.error).toBe('Antigravity usage refresh was cancelled.')
    } finally {
      if (originalPath === undefined) {
        delete process.env.PATH
      } else {
        process.env.PATH = originalPath
      }
      await rm(root, { recursive: true, force: true })
    }
  }
)

it.skipIf(process.platform === 'win32')(
  'reports usage from the token file agy uses for the hour after its locked keyring timed out',
  async () => {
    vi.spyOn(process, 'platform', 'get').mockReturnValue('linux')
    vi.spyOn(nativeLinuxCredentials, 'readAntigravityLinuxCredential').mockRejectedValue(
      new Error('Your Linux keyring is locked')
    )
    const home = await mkdtemp(path.join(tmpdir(), 'agy-linux-keyring-timeout-'))
    try {
      const root = path.join(home, '.gemini', 'antigravity-cli')
      await mkdir(path.join(root, 'cache'), { recursive: true })
      await writeFile(path.join(root, 'antigravity-oauth-token'), '{}', { mode: 0o600 })
      await writeFile(path.join(root, 'cache', 'antigravity-keyring-unavailable'), '')
      const usage = JSON.stringify({
        status: 'SUCCESS',
        command: {
          name: 'usage',
          data: {
            groups: [
              {
                name: 'Gemini models',
                buckets: [
                  {
                    id: 'gemini-weekly',
                    name: 'Weekly Limit Remaining',
                    window: 'weekly',
                    remaining_fraction: 0.66,
                    reset_time: '2026-12-07T00:00:00Z',
                    disabled: false
                  }
                ]
              }
            ]
          }
        }
      })

      const limits = await fetchAntigravityRateLimits({
        platform: 'linux',
        now: () => 1_700_000_000_000,
        resolveEnvironment: async () => ({
          PATH: '/usr/bin',
          HOME: home,
          DBUS_SESSION_BUS_ADDRESS: 'unix:path=/run/user/1000/bus'
        }),
        resolveCommand: async () => '/usr/local/bin/agy',
        runCommand: async (spec) =>
          spec.args?.[0] === '--version'
            ? { code: 0, signal: null, stdout: '1.5.23\n', stderr: '', timedOut: false }
            : { code: 0, signal: null, stdout: `${usage}\n`, stderr: '', timedOut: false }
      })

      expect(limits.status).toBe('ok')
      expect(limits.weekly?.usedPercent).toBe(34)
    } finally {
      await rm(home, { recursive: true, force: true })
    }
  }
)
