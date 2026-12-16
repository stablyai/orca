import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isGhAuthenticated, isGlabAuthenticated } from './hosted-cli-auth-probe'

const { execLocal, readLock } = vi.hoisted(() => ({ execLocal: vi.fn(), readLock: vi.fn() }))
vi.mock('../macos-keychain/lock-state', () => ({ readMacOSKeychainLock: readLock }))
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
  vi.unstubAllEnvs()
})

describe('isGhAuthenticated', () => {
  it('answers from the stored token when auth status times out on the network', async () => {
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'auth token': async () => ({ stdout: 'gho_x\n', stderr: '' })
    })
    await expect(isGhAuthenticated({ binary: 'gh' })).resolves.toBe(true)
  })

  it('preserves the last auth result while the keychain is locked and no env token is available', async () => {
    vi.stubEnv('GH_HOST', 'github.com')
    readLock.mockResolvedValue('locked')
    answer({
      'auth status': () => Promise.reject(timedOut()),
      'auth token': async () => {
        if (!process.env.GH_TOKEN) {
          throw failed('no oauth token found for github.com')
        }
        return { stdout: 'fake-environment-token\n', stderr: '' }
      }
    })

    await expect(isGhAuthenticated({ binary: 'gh' }, true)).resolves.toBe(true)

    vi.stubEnv('GH_TOKEN', 'fake-environment-token')
    await expect(isGhAuthenticated({ binary: 'gh' })).resolves.toBe(true)
  })

  it.each([
    ['github.com', 'GH_ENTERPRISE_TOKEN', 'GITHUB_TOKEN'],
    ['api.github.com', 'GH_ENTERPRISE_TOKEN', 'GH_TOKEN'],
    ['API.GitHub.Localhost', 'GITHUB_ENTERPRISE_TOKEN', 'GITHUB_TOKEN'],
    ['git.example.com', 'GH_TOKEN', 'GH_ENTERPRISE_TOKEN'],
    ['git.example.com', 'GITHUB_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']
  ])(
    'keeps a locked keychain out of the fallback on %s with only %s set',
    async (host, unrelated, applicable) => {
      vi.stubEnv('GH_HOST', host)
      vi.stubEnv(unrelated, 'other-host')
      readLock.mockResolvedValue('locked')
      answer({
        'auth status': () => Promise.reject(timedOut()),
        'auth token': async () => ({ stdout: 'token-after-unlock\n', stderr: '' })
      })

      await expect(isGhAuthenticated({}, false)).resolves.toBe(false)
      vi.stubEnv(unrelated, undefined)
      vi.stubEnv(applicable, 'this-host')
      await expect(isGhAuthenticated({}, false)).resolves.toBe(true)
    }
  )

  it.each([
    ['2.44.1', 'GH_ENTERPRISE_TOKEN', 'GITHUB_TOKEN'],
    ['2.45.0', 'GH_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']
  ])(
    'uses the token accepted by gh %s for a locked ghe.com host',
    async (ghVersion, applicable, unrelated) => {
      vi.stubEnv('GH_HOST', 'team.ghe.com')
      readLock.mockResolvedValue('locked')
      answer({
        'auth status': () => Promise.reject(timedOut()),
        'auth token': async () => ({ stdout: 'fixture-token\n', stderr: '' })
      })
      vi.stubEnv(applicable, 'this-host')
      await expect(isGhAuthenticated({ ghVersion })).resolves.toBe(true)
      vi.stubEnv(applicable, undefined)
      vi.stubEnv(unrelated, 'other-host')
      await expect(isGhAuthenticated({ ghVersion })).resolves.toBe(false)
      await expect(isGhAuthenticated({})).resolves.toBe(false)
    }
  )

  it('uses the sole configured host unless GH_HOST overrides it and defaults to github.com for multiple hosts', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-gh-hosts-'))
    try {
      vi.stubEnv('GH_CONFIG_DIR', dir)
      vi.stubEnv('GITHUB_ENTERPRISE_TOKEN', 'enterprise-only')
      readLock.mockResolvedValue('locked')
      answer({
        'auth status': () => Promise.reject(timedOut()),
        'auth token': async () => ({ stdout: 'fixture-token\n', stderr: '' })
      })
      const hosts = join(dir, 'hosts.yml')
      await expect(isGhAuthenticated({})).resolves.toBe(false)
      await writeFile(hosts, 'git.example.com:\n  user: fixture\n')
      await expect(isGhAuthenticated({})).resolves.toBe(true)
      vi.stubEnv('GH_HOST', 'api.github.com')
      await expect(isGhAuthenticated({})).resolves.toBe(false)
      vi.stubEnv('GH_HOST', undefined)
      await writeFile(hosts, 'git.example.com: {}\nsecond.example.com: {}\n')
      await expect(isGhAuthenticated({})).resolves.toBe(false)
      vi.stubEnv('GITHUB_ENTERPRISE_TOKEN', undefined)
      vi.stubEnv('GITHUB_TOKEN', 'cloud-only')
      await expect(isGhAuthenticated({})).resolves.toBe(true)
      await writeFile(hosts, 'git.example.com: {}\n')
      await expect(isGhAuthenticated({})).resolves.toBe(false)
      await writeFile(hosts, 'git.example.com: [')
      await expect(isGhAuthenticated({})).resolves.toBe(false)
      await rm(hosts)
      await expect(isGhAuthenticated({})).resolves.toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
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
