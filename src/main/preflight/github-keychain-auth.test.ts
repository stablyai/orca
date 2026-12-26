import { afterEach, assert, beforeEach, expect, it, vi } from 'vitest'
import {
  clearGhRateLimitBlock,
  getGhRateLimitBlockedUntilMs
} from '../git/command-runner/hosted-cli/gh-rate-limit-breaker'
import { probeGhAuthentication } from './hosted-cli-auth-probe'

const { execLocal, readLock } = vi.hoisted(() => ({ execLocal: vi.fn(), readLock: vi.fn() }))
vi.mock('../github/api/rate-limit', () => ({ noteRepositoryRateLimitSpend: vi.fn() }))
vi.mock('../macos-keychain/lock-state', () => ({ readMacOSKeychainLock: readLock }))
vi.mock('./preflight-command-exec', () => ({
  execLocalPreflightCommandOrThrow: execLocal,
  execCommandInWslOrThrow: vi.fn()
}))

const timedOut = () =>
  Object.assign(new Error('Failed running gh'), { timedOut: true, code: 'ETIMEDOUT' })
const failed = (stderr: string) =>
  Object.assign(new Error('Failed running gh'), { timedOut: false, code: 1, stdout: '', stderr })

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

it('recovers a launcher token during a locked retry only after online verification', async () => {
  const previous = { authenticated: false, authUnconfirmed: true } as const
  readLock.mockResolvedValue('locked')
  let valid = false
  answer({
    'auth token': async () => ({ stdout: 'launcher-token\n', stderr: '' }),
    'api user --jq .login != null': async () => {
      if (!valid) {
        throw failed('Bad credentials (HTTP 401)')
      }
      return { stdout: 'true\n', stderr: '' }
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
    'api user --jq .login != null': () =>
      Promise.reject(failed('gh: API rate limit exceeded for enterprise.example (HTTP 403)'))
  })
  const result = await probeGhAuthentication({}, { authenticated: false, authUnconfirmed: true })
  expect(result).toMatchObject({
    authenticated: false,
    authUnconfirmed: true,
    authRetryAt: expect.any(Number)
  })
  expect(getGhRateLimitBlockedUntilMs('core')).toBeNull()
  assert(typeof result !== 'boolean')
  answer({
    'auth token': async () => ({ stdout: 'launcher-token', stderr: '' }),
    'api user --jq .login != null': async () => ({ stdout: 'true', stderr: '' })
  })
  await expect(probeGhAuthentication({}, result)).resolves.toEqual(result)
})

it('does not certify an invalid local token when a locked retry cannot verify it online', async () => {
  const previous = { authenticated: false, authUnconfirmed: true } as const
  answer({
    'auth status': () => Promise.reject(failed('The token is invalid')),
    'auth token': async () => ({ stdout: 'revoked-token\n', stderr: '' }),
    'api user --jq .login != null': () => Promise.reject(timedOut())
  })
  readLock.mockResolvedValue('locked')
  await expect(probeGhAuthentication({}, previous)).resolves.toEqual(previous)
  readLock.mockResolvedValue('unlocked')
  await expect(probeGhAuthentication({}, previous)).resolves.toBe(false)
})
