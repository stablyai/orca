import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'
import {
  clearGhRateLimitBlock,
  getGhRateLimitBlockedUntilMs
} from '../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { currentRateLimitReading, recordRateLimitReading } from '../github/api/rate-limit-windows'
import { probeGhAuthentication } from './hosted-cli-auth-probe'

const { execLocal, readLock } = vi.hoisted(() => ({ execLocal: vi.fn(), readLock: vi.fn() }))
vi.mock('../macos-keychain/lock-state', () => ({ readMacOSKeychainLock: readLock }))
vi.mock('./preflight-command-exec', () => ({
  execLocalPreflightCommandOrThrow: execLocal,
  execCommandInWslOrThrow: vi.fn()
}))

const timedOut = () =>
  Object.assign(new Error('Failed running gh'), { timedOut: true, code: 'ETIMEDOUT' })
const failed = (stderr: string) =>
  Object.assign(new Error('Failed running gh'), { timedOut: false, code: 1, stdout: '', stderr })

// Match the wire command so an unfiltered user response cannot masquerade as verified output.
const apiUser =
  'api user --jq select(.login != null) | "ok:" + ((.html_url // .url // "") | split("/")[2] // "")'

function answer(responses: Record<string, () => Promise<{ stdout: string; stderr: string }>>) {
  execLocal.mockImplementation((_binary: string, args: string[]) => {
    const respond = responses[args.join(' ')]
    return respond ? respond() : Promise.reject(new Error(`unexpected ${args.join(' ')}`))
  })
}

beforeEach(() => {
  execLocal.mockReset()
  readLock.mockReset().mockResolvedValue('unlocked')
  for (const name of [
    'GH_HOST',
    'GH_TOKEN',
    'GITHUB_TOKEN',
    'GH_ENTERPRISE_TOKEN',
    'GITHUB_ENTERPRISE_TOKEN'
  ]) {
    vi.stubEnv(name, undefined)
  }
})

afterEach(() => {
  clearGhRateLimitBlock('core')
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

it.each([
  ['GH_TOKEN', 'GITHUB_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'],
  ['GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'GITHUB_TOKEN']
])(
  'lets gh select %s without treating a locked store as a login',
  async (primary, alias, other) => {
    readLock.mockResolvedValue('locked')
    execLocal.mockImplementation(
      async (_binary: string, args: string[], options: { extraEnv?: Record<string, string> }) => {
        if (args[1] === 'status') {
          throw timedOut()
        }
        const env = { ...process.env, ...options.extraEnv }
        // An unguarded lookup would reach a stored credential and incorrectly confirm the login.
        return { stdout: env[primary] || env[alias] || 'stored-credential', stderr: '' }
      }
    )
    vi.stubEnv(other, 'other-host')
    await expect(probeGhAuthentication({}, { authenticated: false })).resolves.toEqual({
      authenticated: false,
      authUnconfirmed: true
    })
    await expect(probeGhAuthentication({}, { authenticated: true })).resolves.toEqual({
      authenticated: true,
      authUnconfirmed: true
    })
    vi.stubEnv(other, undefined)
    vi.stubEnv(alias, 'this-host')
    await expect(probeGhAuthentication({}, { authenticated: false })).resolves.toBe(true)
  }
)

it('settles a first inconclusive token read after unlock without certifying an old login', async () => {
  answer({
    'auth status': () => Promise.reject(timedOut()),
    'auth token': () => Promise.reject(timedOut())
  })
  readLock.mockResolvedValue('locked')
  const pending = { authenticated: false, authUnconfirmed: true } as const
  await expect(probeGhAuthentication({})).resolves.toEqual(pending)
  readLock.mockResolvedValue('unlocked')
  await expect(probeGhAuthentication({}, pending)).resolves.toBe(false)
  await expect(probeGhAuthentication({})).resolves.toBe(false)
  await expect(probeGhAuthentication({}, { authenticated: true })).resolves.toEqual({
    authenticated: true,
    authUnconfirmed: true
  })
})

it('recovers a launcher token during a locked retry only after online verification', async () => {
  const previous = { authenticated: false, authUnconfirmed: true } as const
  readLock.mockResolvedValue('locked')
  let valid = false
  answer({
    'auth token': async () => ({ stdout: 'launcher-token\n', stderr: '' }),
    [apiUser]: async () => {
      if (!valid) {
        throw failed('Bad credentials (HTTP 401)')
      }
      return { stdout: 'ok:github.com\n', stderr: '' }
    }
  })
  await expect(probeGhAuthentication({}, previous)).resolves.toEqual(previous)
  await expect(probeGhAuthentication({}, { ...previous, authenticated: true })).resolves.toEqual(
    previous
  )
  valid = true
  await expect(probeGhAuthentication({}, previous)).resolves.toBe(true)
})

it('keeps a locked launcher limit from blocking unrelated github.com commands', async () => {
  readLock.mockResolvedValue('locked')
  answer({
    'auth token': async () => ({ stdout: 'launcher-token', stderr: '' }),
    [apiUser]: () =>
      Promise.reject(failed('gh: API rate limit exceeded for enterprise.example (HTTP 403)'))
  })
  const limited = { binary: '/enterprise/gh' }
  const result = await probeGhAuthentication(limited, {
    authenticated: false,
    authUnconfirmed: true
  })
  expect(result).toMatchObject({
    authenticated: false,
    authUnconfirmed: true,
    authRetryAt: expect.any(Number)
  })
  expect(getGhRateLimitBlockedUntilMs('core')).toBeNull()
  assert(typeof result !== 'boolean')
  answer({
    'auth token': async () => ({ stdout: 'launcher-token', stderr: '' }),
    [apiUser]: async () => ({ stdout: 'ok:github.com', stderr: '' })
  })
  await expect(probeGhAuthentication(limited, result)).resolves.toEqual(result)
  await expect(probeGhAuthentication({ binary: '/other/gh' }, result)).resolves.toBe(true)
})

it('charges the locked verification to the host selected by the launcher', async () => {
  readLock.mockResolvedValue('locked')
  vi.useFakeTimers({ now: 0, toFake: ['Date'] })
  recordRateLimitReading('core', {
    limit: 100,
    remaining: 80,
    resetAt: 3600
  })
  vi.stubEnv('GH_HOST', 'enterprise.example')
  const previous = { authenticated: false, authUnconfirmed: true } as const
  answer({
    'auth token': async () => ({ stdout: 'launcher-token', stderr: '' }),
    [apiUser]: async () => ({ stdout: 'ok:github.com', stderr: '' })
  })
  await expect(probeGhAuthentication({}, previous)).resolves.toBe(true)
  expect(currentRateLimitReading('core')?.remaining).toBe(79)
  vi.stubEnv('GH_HOST', 'github.com')
  answer({
    'auth token': async () => ({ stdout: 'launcher-token', stderr: '' }),
    [apiUser]: async () => ({ stdout: 'ok:enterprise.example', stderr: '' })
  })
  await expect(probeGhAuthentication({}, previous)).resolves.toBe(true)
  expect(currentRateLimitReading('core')?.remaining).toBe(79)
})

it('does not certify an invalid local token when a locked retry cannot verify it online', async () => {
  const previous = { authenticated: false, authUnconfirmed: true } as const
  answer({
    'auth status': () => Promise.reject(failed('The token is invalid')),
    'auth token': async () => ({ stdout: 'revoked-token\n', stderr: '' }),
    [apiUser]: () => Promise.reject(timedOut())
  })
  readLock.mockResolvedValue('locked')
  await expect(probeGhAuthentication({}, previous)).resolves.toEqual(previous)
  readLock.mockResolvedValue('unlocked')
  await expect(probeGhAuthentication({}, previous)).resolves.toBe(false)
})
