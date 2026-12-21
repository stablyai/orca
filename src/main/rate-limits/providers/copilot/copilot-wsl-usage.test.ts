import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as fetcher from './copilot-fetcher'
import { resolveCopilotUsage } from './copilot-fetcher'
import { parseCopilotLoginFields } from './copilot-wsl-login-fields'
import {
  COPILOT_WSL_READ_SCRIPT,
  readCopilotUsageForTarget,
  readWslCopilotUsage,
  type CopilotWslDeps
} from './copilot-wsl-usage'

const { fetchCopilotRateLimits } = vi.hoisted(() => ({ fetchCopilotRateLimits: vi.fn() }))
vi.mock('./copilot-fetcher', async (importOriginal) => ({
  ...(await importOriginal<typeof fetcher>()),
  fetchCopilotRateLimits
}))

type FetchGh = NonNullable<NonNullable<Parameters<typeof resolveCopilotUsage>[0]>['fetchGh']>
const noGh: FetchGh = async () => ({
  status: 'error',
  message: 'spawn gh ENOENT',
  failureKind: 'cli-unavailable'
})
const signal = () => new AbortController().signal
const homes: string[] = []

async function guest(files: { config?: unknown; raw?: string; cache?: unknown }) {
  const home = await mkdtemp(join(tmpdir(), 'copilot-wsl-'))
  homes.push(home)
  if (files.raw !== undefined || files.config !== undefined) {
    await mkdir(join(home, '.copilot'), { recursive: true })
    await writeFile(
      join(home, '.copilot', 'config.json'),
      files.raw ?? JSON.stringify(files.config, null, 2)
    )
  }
  if (files.cache !== undefined) {
    await mkdir(join(home, '.cache', 'copilot'), { recursive: true })
    await writeFile(
      join(home, '.cache', 'copilot', 'copilot-user-cache.json'),
      JSON.stringify(files.cache)
    )
  }
  return async (spec: Parameters<CopilotWslDeps['run']>[0]) => {
    const { stdout } = await promisify(execFile)('sh', ['-c', spec.script ?? ''], {
      env: { PATH: process.env.PATH, HOME: home }
    })
    return { code: 0, timedOut: false, stdout }
  }
}

const deps = (run: CopilotWslDeps['run'], fetchGh: FetchGh = noGh): CopilotWslDeps => ({
  runningState: async () => 'running',
  run,
  resolve: (options) => resolveCopilotUsage({ ...options, fetchGh })
})

const user = (login: string) => ({
  login,
  copilot_plan: 'business',
  quota_snapshots: {
    premium_interactions: { entitlement: 300, remaining: 240, percent_remaining: 80 }
  },
  quota_reset_date: '2099-01-01'
})
const signedIn = {
  lastLoggedInUser: { host: 'https://github.com', login: 'wsl-dev' },
  loggedInUsers: [{ host: 'https://github.com', login: 'other' }]
}

afterEach(async () => {
  vi.useRealTimers()
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})

describe('parseCopilotLoginFields', () => {
  it('enforces precedence, per-object host scoping, JSON escapes, and schema shape', () => {
    const parse = (s: string) => parseCopilotLoginFields(s.split(' | '))
    expect(
      parse(
        '{ | "loggedInUsers":[ | { | "host":"https://ghe.example.com" | "login":"first" | } | ] | "lastLoggedInUser":{ | "host":"https:\\/\\/github.com" | "login":"last\\u002duser" | } | }'
      )
    ).toEqual({ login: 'last-user', host: 'github.com' })
    expect(
      parse(
        '{ | "logged_in_users":[ | { | "login":"dev" | } | { | "host":"https://ghe.example.com" | "login":"other" | } | ] | }'
      )
    ).toEqual({ login: 'dev', host: 'github.com' })
    expect(
      parse(
        '{ | "lastLoggedInUser":{ | "login":"dev" | "proxy":{ | "host":"evil.example.com" | } | } | }'
      )
    ).toEqual({ login: 'dev', host: 'github.com' })
    expect(parse('{ | "other":{ | "login":"nope" | } | }')).toBeNull()
    expect(parse('{ | "lastLoggedInUser":[ | { | "login":"nope" | } | ] | }')).toBeNull()
  })
})

describe.skipIf(process.platform === 'win32')('readWslCopilotUsage', () => {
  it('never starts a stopped distro or falls back to host for an unnamed distro', async () => {
    const run = vi.fn()
    expect(
      await readWslCopilotUsage('Ubuntu', signal(), {
        ...deps(run),
        runningState: async () => 'stopped'
      })
    ).toBeNull()
    expect(run).not.toHaveBeenCalled()
    await expect(
      readCopilotUsageForTarget({ runtime: 'wsl', wslDistro: null }, signal())
    ).rejects.toThrow('No WSL distro')
    expect(fetchCopilotRateLimits).not.toHaveBeenCalled()
  })

  it('filters JSONC config to login/host only, requires config sign-in for cache, and reports failures', async () => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(Date.parse('2026-12-03T15:00:00.000Z'))
    const raw = [
      '// { "lastLoggedInUser": { "login": "commented" } }',
      '{ /* { [ "login": "block" */ "secretValue": "do-not-read",',
      '  "trustedFolders": ["C:\\\\[folder", "quote\\"brace{bracket["],',
      '  "lastLoggedInUser":\n  { "host": "https://ghe.example.com", "login": "wsl-dev" } }'
    ].join('\n')
    const run = await guest({ raw })
    const { stdout } = await run({ script: COPILOT_WSL_READ_SCRIPT, loginPath: 'none' })
    expect(stdout).not.toContain('do-not-read')
    expect(stdout).not.toContain('secretValue')
    expect(stdout).toContain('field:"login":"wsl-dev"')

    const fetchGh = vi.fn<FetchGh>(async () => ({
      status: 'ok',
      response: user('wsl-dev'),
      login: 'wsl-dev'
    }))
    const live = await readWslCopilotUsage('Ubuntu', signal(), deps(run, fetchGh))
    expect(fetchGh).toHaveBeenCalledWith('ghe.example.com', expect.any(AbortSignal))
    expect(live?.status).toBe('ok')
    expect(live?.usageMetadata?.account?.id).toBe('wsl-dev')

    const cache = {
      copilotUserCache: {
        entry: { retrievedAt: '2026-12-03T12:00:00.000Z', response: user('wsl-dev') }
      }
    }
    expect(
      (await readWslCopilotUsage('Debian', signal(), deps(await guest({ cache }))))?.usageMetadata
        ?.failureKind
    ).toBe('missing-credentials')
    expect(
      (
        await readWslCopilotUsage(
          'Debian',
          signal(),
          deps(await guest({ config: { loggedInUsers: [] }, cache }))
        )
      )?.usageMetadata?.failureKind
    ).toBe('missing-credentials')
    const cached = await readWslCopilotUsage(
      'Ubuntu',
      signal(),
      deps(await guest({ config: signedIn, cache }))
    )
    expect(cached?.status).toBe('ok')
    expect(cached?.usageMetadata?.credentialSource).toBe('cli-cache')

    const noGhReading = await readWslCopilotUsage(
      'Ubuntu',
      signal(),
      deps(await guest({ config: signedIn }))
    )
    expect(noGhReading?.status).toBe('unavailable')
    expect(noGhReading?.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(noGhReading?.usageMetadata?.account?.id).toBe('wsl-dev')
    await expect(
      readWslCopilotUsage(
        'Ubuntu',
        signal(),
        deps(vi.fn(async () => ({ code: 1, timedOut: false, stdout: '' })))
      )
    ).rejects.toThrow('WSL (Ubuntu)')
  })

  it('shows no numbers and names the Windows GitHub CLI when it is signed in as another account', async () => {
    const fetchGh = vi.fn<FetchGh>(async () => ({
      status: 'ok',
      response: user('win-dev'),
      login: 'win-dev'
    }))
    const reading = await readWslCopilotUsage(
      'Ubuntu',
      signal(),
      deps(await guest({ config: signedIn }), fetchGh)
    )
    expect(fetchGh).toHaveBeenCalled()
    expect(reading?.status).toBe('unavailable')
    expect(reading?.session ?? null).toBeNull()
    expect(reading?.monthly ?? null).toBeNull()
    expect(reading?.buckets ?? []).toEqual([])
    expect(reading?.usageMetadata?.account?.id).toBe('wsl-dev')
    expect(reading?.error).toBe(
      'Copilot in WSL (Ubuntu) uses @wsl-dev, but the Windows GitHub CLI is signed in as @win-dev. Sign it in as @wsl-dev to show these AI credits.'
    )

    const noGhReading = await readWslCopilotUsage(
      'Ubuntu',
      signal(),
      deps(await guest({ config: signedIn }))
    )
    expect(noGhReading?.error).toBe(
      'Copilot in WSL (Ubuntu) is signed in as @wsl-dev, but the Windows GitHub CLI is not signed in as that account and Copilot CLI has no fresh cached usage.'
    )
  })
})
