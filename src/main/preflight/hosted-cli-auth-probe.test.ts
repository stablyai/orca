import { beforeEach, describe, expect, it, vi } from 'vitest'
import { isGhAuthenticated, isGlabAuthenticated } from './hosted-cli-auth-probe'

const { execLocal } = vi.hoisted(() => ({ execLocal: vi.fn() }))
vi.mock('../ipc/preflight/preflight-command-exec', () => ({
  execLocalPreflightCommandOrThrow: execLocal,
  execCommandInWslOrThrow: vi.fn()
}))

const timedOut = () =>
  Object.assign(new Error('Failed running gh'), { timedOut: true, code: 'ETIMEDOUT' })
const failed = (stderr: string) =>
  Object.assign(new Error('Failed running gh'), { timedOut: false, code: 1, stdout: '', stderr })

function answer(responses: Record<string, () => Promise<{ stdout: string; stderr: string }>>) {
  execLocal.mockImplementation((_binary: string, args: string[]) => {
    const respond = responses[args.slice(0, 2).join(' ')]
    return respond ? respond() : Promise.reject(new Error(`unexpected ${args.join(' ')}`))
  })
}

beforeEach(() => {
  execLocal.mockReset()
})

describe('isGhAuthenticated', () => {
  it('answers from the stored token when auth status times out on the network', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'auth token': async () => ({ stdout: 'gho_x\n', stderr: '' })
    })
    await expect(isGhAuthenticated({ binary: 'gh' })).resolves.toBe(true)
  })

  it('reports signed out when auth status times out and gh has no token', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'auth token': () => Promise.reject(failed('no oauth token found for github.com'))
    })
    await expect(isGhAuthenticated({ binary: 'gh' }, true)).resolves.toBe(false)
  })

  it('reports signed out when auth status times out and the stored token has expired', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'auth token': () =>
        Promise.reject(
          failed(
            "the token for github.com has expired; please run 'gh auth login' to re-authenticate"
          )
        )
    })
    await expect(isGhAuthenticated({ binary: 'gh' }, true)).resolves.toBe(false)
  })

  it('keeps the previous answer when the local check cannot decide', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'auth token': () => Promise.reject(failed('unknown command "token" for "gh auth"'))
    })
    await expect(isGhAuthenticated({ binary: 'gh' }, true)).resolves.toBe(true)
    await expect(isGhAuthenticated({ binary: 'gh' })).resolves.toBe(false)
  })

  it('trusts a definitive signed-out answer over a stored token', async () => {
    answer({
      'auth status': () => Promise.reject(failed('You are not logged into any GitHub hosts.')),
      'auth token': async () => ({ stdout: 'gho_revoked\n', stderr: '' })
    })
    await expect(isGhAuthenticated({ binary: 'gh' })).resolves.toBe(false)
  })
})

describe('isGlabAuthenticated', () => {
  it('answers from the stored token when auth status times out on the network', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get': async () => ({ stdout: 'glpat-x\n', stderr: '' })
    })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(true)
  })

  it('reports signed out when auth status times out and glab has no token', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get': async () => ({ stdout: '', stderr: '' })
    })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(false)
  })
})
