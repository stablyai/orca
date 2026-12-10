import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as fetcher from './copilot-fetcher'
import { resolveCopilotUsage } from './copilot-fetcher'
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

/** Runs the real read script under sh against a fake guest $HOME holding this config.json. */
async function guestWithConfig(config: unknown): Promise<CopilotWslDeps['run']> {
  const home = await mkdtemp(join(tmpdir(), 'copilot-wsl-'))
  homes.push(home)
  if (config !== undefined) {
    await mkdir(join(home, '.copilot'))
    await writeFile(join(home, '.copilot', 'config.json'), JSON.stringify(config, null, 2))
  }
  return async (spec) => {
    const { stdout } = await promisify(execFile)('sh', ['-c', spec.script ?? ''], {
      env: { PATH: process.env.PATH, HOME: home }
    })
    return { code: 0, timedOut: false, stdout }
  }
}

function deps(run: CopilotWslDeps['run'], fetchGh: FetchGh = noGh): CopilotWslDeps {
  return {
    runningState: async () => 'running',
    run,
    // Why: never spawn the real `gh`; the test controls whose account it is signed in to.
    resolve: (options) => resolveCopilotUsage({ ...options, fetchGh })
  }
}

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
  loggedInUsers: [{ host: 'https://github.com', login: 'other' }],
  staff: true
}

afterEach(async () => {
  await Promise.all(homes.splice(0).map((home) => rm(home, { recursive: true, force: true })))
})

describe.skipIf(process.platform === 'win32')('readWslCopilotUsage', () => {
  it('never starts a stopped distro to read its Copilot sign-in', async () => {
    const run = vi.fn()
    const reading = await readWslCopilotUsage('Ubuntu', signal(), {
      ...deps(run),
      runningState: async () => 'stopped'
    })
    expect(reading).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it("reads usage for the distro's Copilot login, not this computer's", async () => {
    const fetchGh = vi.fn<FetchGh>(async () => ({
      status: 'ok',
      response: user('wsl-dev'),
      login: 'wsl-dev'
    }))
    const reading = await readWslCopilotUsage(
      'Ubuntu',
      signal(),
      deps(await guestWithConfig(signedIn), fetchGh)
    )
    expect(fetchGh).toHaveBeenCalledWith('github.com', expect.any(AbortSignal))
    expect(reading?.status).toBe('ok')
    expect(reading?.usageMetadata?.account?.id).toBe('wsl-dev')
  })

  it('returns only the sign-in login and host fields from the distro config', async () => {
    const run = await guestWithConfig({ ...signedIn, secretValue: 'do-not-read' })
    const { stdout } = await run({ script: COPILOT_WSL_READ_SCRIPT, loginPath: 'none' })
    expect(stdout).not.toContain('do-not-read')
    expect(stdout).not.toContain('staff')
    expect(stdout).toContain('"login": "wsl-dev"')
  })

  it("pairs a saved user's host only from that user, through the real script", async () => {
    const fetchGh = vi.fn<FetchGh>(async () => ({
      status: 'ok',
      response: user('dev'),
      login: 'dev'
    }))
    const config = {
      trustedFolders: ['/src/a[b]{c}'],
      loggedInUsers: [{ login: 'dev' }, { host: 'https://ghe.example.com', login: 'other' }]
    }
    const reading = await readWslCopilotUsage(
      'Ubuntu',
      signal(),
      deps(await guestWithConfig(config), fetchGh)
    )
    expect(fetchGh).toHaveBeenCalledWith('github.com', expect.any(AbortSignal))
    expect(reading?.usageMetadata?.account?.id).toBe('dev')
  })

  it('reports the distro, not this computer, when it has no Copilot sign-in', async () => {
    const reading = await readWslCopilotUsage(
      'Debian',
      signal(),
      deps(await guestWithConfig(undefined))
    )
    expect(reading?.usageMetadata?.failureKind).toBe('missing-credentials')
    expect(reading?.error).toContain('WSL (Debian)')
  })

  it('keeps a signed-in distro set up when the Windows GitHub CLI cannot read its credits', async () => {
    const reading = await readWslCopilotUsage(
      'Ubuntu',
      signal(),
      deps(await guestWithConfig(signedIn))
    )
    expect(reading?.status).toBe('unavailable')
    expect(reading?.usageMetadata?.failureKind).toBe('usage-unavailable')
    expect(reading?.error).toContain('Windows GitHub CLI is not signed in as that account')
  })

  it('names the Windows GitHub CLI when it is signed in as another account', async () => {
    const fetchGh: FetchGh = async () => ({ status: 'ok', response: user('win'), login: 'win' })
    const reading = await readWslCopilotUsage(
      'Ubuntu',
      signal(),
      deps(await guestWithConfig(signedIn), fetchGh)
    )
    expect(reading?.session ?? null).toBeNull()
    expect(reading?.error).toContain('the Windows GitHub CLI is signed in as @win')
  })

  it('fails when the distro read itself fails', async () => {
    const run = vi.fn(async () => ({ code: 1, timedOut: false, stdout: '' }))
    await expect(readWslCopilotUsage('Ubuntu', signal(), deps(run))).rejects.toThrow('WSL (Ubuntu)')
  })
})

describe('readCopilotUsageForTarget', () => {
  it("never falls back to this computer's Copilot sign-in for an unnamed distro", async () => {
    await expect(
      readCopilotUsageForTarget({ runtime: 'wsl', wslDistro: null }, signal())
    ).rejects.toThrow('No WSL distro')
    expect(fetchCopilotRateLimits).not.toHaveBeenCalled()
  })
})
