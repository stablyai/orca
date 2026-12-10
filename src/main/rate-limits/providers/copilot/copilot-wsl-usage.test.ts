import { describe, expect, it, vi } from 'vitest'
import type * as fetcher from './copilot-fetcher'
import { resolveCopilotUsage } from './copilot-fetcher'
import {
  readCopilotUsageForTarget,
  readWslCopilotUsage,
  type CopilotWslDeps
} from './copilot-wsl-usage'

const { fetchCopilotRateLimits } = vi.hoisted(() => ({ fetchCopilotRateLimits: vi.fn() }))
vi.mock('./copilot-fetcher', async (importOriginal) => ({
  ...(await importOriginal<typeof fetcher>()),
  fetchCopilotRateLimits
}))

const b64 = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64')

type FetchGh = NonNullable<NonNullable<Parameters<typeof resolveCopilotUsage>[0]>['fetchGh']>
const noGh: FetchGh = async () => ({
  status: 'error',
  message: 'ENOENT',
  failureKind: 'cli-unavailable'
})

function deps(overrides: Partial<CopilotWslDeps> & { fetchGh?: FetchGh } = {}): CopilotWslDeps {
  const { fetchGh = noGh, ...rest } = overrides
  return {
    runningState: async () => 'running',
    run: vi.fn(async () => ({ code: 0, timedOut: false, stdout: 'config:-\ncache:-\n' })),
    // Why: never spawn the real `gh`; the test controls whose account it is signed in to.
    resolve: (options) => resolveCopilotUsage({ ...options, fetchGh }),
    ...rest
  }
}

const user = (login: string) => ({
  login,
  copilot_plan: 'business',
  quota_snapshots: {
    premium_interactions: {
      entitlement: 300,
      remaining: 240,
      percent_remaining: 80,
      unlimited: false
    }
  },
  quota_reset_date: '2099-01-01'
})

describe('readWslCopilotUsage', () => {
  it('never starts a stopped distro to read its Copilot sign-in', async () => {
    const run = vi.fn()
    const reading = await readWslCopilotUsage(
      'Ubuntu',
      new AbortController().signal,
      deps({ runningState: async () => 'stopped', run })
    )
    expect(reading).toBeNull()
    expect(run).not.toHaveBeenCalled()
  })

  it("reads usage for the distro's Copilot login, not this computer's", async () => {
    const fetchGh: FetchGh = async () => ({
      status: 'ok',
      response: user('wsl-dev'),
      login: 'wsl-dev'
    })
    const run = vi.fn(async () => ({
      code: 0,
      timedOut: false,
      stdout: `config:${b64({ lastLoggedInUser: { login: 'wsl-dev', host: 'https://github.com' } })}\ncache:-\n`
    }))
    const reading = await readWslCopilotUsage(
      'Ubuntu',
      new AbortController().signal,
      deps({ run, fetchGh })
    )
    expect(run).toHaveBeenCalledWith(
      expect.objectContaining({ distro: 'Ubuntu', loginPath: 'none' })
    )
    expect(reading?.status).toBe('ok')
    expect(reading?.usageMetadata?.account?.id).toBe('wsl-dev')
  })

  it('reports the distro, not this computer, when it has no Copilot sign-in', async () => {
    const reading = await readWslCopilotUsage('Debian', new AbortController().signal, deps())
    expect(reading?.status).toBe('unavailable')
    expect(reading?.usageMetadata?.failureKind).toBe('missing-credentials')
    expect(reading?.error).toContain('WSL (Debian)')
  })

  it('fails when the distro read itself fails', async () => {
    const run = vi.fn(async () => ({ code: 1, timedOut: false, stdout: '' }))
    await expect(
      readWslCopilotUsage('Ubuntu', new AbortController().signal, deps({ run }))
    ).rejects.toThrow('WSL (Ubuntu)')
  })
})

describe('readCopilotUsageForTarget', () => {
  it("never falls back to this computer's Copilot sign-in for an unnamed distro", async () => {
    await expect(
      readCopilotUsageForTarget({ runtime: 'wsl', wslDistro: null }, new AbortController().signal)
    ).rejects.toThrow('No WSL distro')
    expect(fetchCopilotRateLimits).not.toHaveBeenCalled()
  })
})
