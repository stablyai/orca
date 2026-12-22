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
    const respond = responses[args.join(' ')]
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
  const out = (stdout: string) => async () => ({ stdout, stderr: '' })
  const comToken = 'config get token --host gitlab.com'
  const selfHostedToken = 'config get token --host GitLab.Example.com'

  // glab 1.36 `auth status` (commands/auth/status/status.go): every host fails, yet it exits 0.
  it('reads a status that exits 0 with no host logged in as signed out, and one with a login as signed in', async () => {
    const stderr = [
      'gitlab.com',
      '  x gitlab.com: api call failed: GET https://gitlab.com/api/v4/user: 401 {message: 401 Unauthorized}',
      '  ✓ Git operations for gitlab.com configured to use ssh protocol.',
      '  ✓ API calls for gitlab.com are made over https protocol',
      '  ✓ REST API Endpoint: https://gitlab.com/api/v4/',
      '  ✓ GraphQL Endpoint: https://gitlab.com/api/graphql/',
      '  x No token provided',
      ''
    ].join('\n')
    answer({ 'auth status': async () => ({ stdout: '', stderr }) })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(false)

    // One logged-in host still counts, as when a failing host makes newer glab exit 1.
    const mixed = [
      'gitlab.com',
      '  ✓ Logged in to gitlab.com as alice (keyring)',
      'gitlab.internal',
      '  x No token provided',
      ''
    ].join('\n')
    answer({ 'auth status': async () => ({ stdout: '', stderr: mixed }) })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(true)
  })

  it('answers from the gitlab.com token without a second read', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get host': out('gitlab.com\n'),
      [comToken]: out('glpat-x\n')
    })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(true)
    expect(execLocal).toHaveBeenCalledTimes(3)
  })

  it('answers from the default host token for a self-hosted-only login', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get host': out('GitLab.Example.com\n'),
      [comToken]: out(''),
      [selfHostedToken]: out('glpat-x\n')
    })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(true)
  })

  it('lowercases a GITLAB_HOST URL and drops its scheme and subfolder', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get host': out('https://GitLab.Example.com/gitlab/\n'),
      [comToken]: out(''),
      'config get token --host gitlab.example.com': out('glpat-x\n')
    })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(true)
  })

  it('skips the default host read when the keyring hangs on gitlab.com', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get host': out('GitLab.Example.com\n'),
      [comToken]: () => Promise.reject(timedOut()),
      [selfHostedToken]: out('glpat-x\n')
    })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(false)
    expect(execLocal).toHaveBeenCalledTimes(3)
  })

  it('reports signed out when auth status times out and no host has a token', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'config get host': out('GitLab.Example.com\n'),
      [comToken]: out(''),
      [selfHostedToken]: out('')
    })
    await expect(isGlabAuthenticated({ binary: 'glab' })).resolves.toBe(false)
  })
})
