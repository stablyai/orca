import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  setDefaultProxySessionResolver,
  type ProxySession
} from '../../network/electron-default-proxy-session'
import { shouldRetryPluginGitProxyError } from './plugin-git-process'
import { resolvePluginGitRefCommit } from './plugin-git-ref-resolution'
import { runPluginGit } from './plugin-git-repository'

vi.mock('../../git/command-runner/git-exec-file', { spy: true })

const CATALOG_URL = 'https://github.com/stablyai/orca-community-plugins'
const CORP_URL = 'https://git.corp.internal/org/repo'
const COMMIT = 'b'.repeat(40)
const savedProxyEnv: [string, string | undefined][] = []

function clearProxyEnvs(): void {
  for (const key of Object.keys(process.env)) {
    if (/^(?:https?|all|no)_proxy$/i.test(key)) {
      savedProxyEnv.push([key, process.env[key]])
      delete process.env[key]
    }
  }
}

function setProxyEnv(overrides: Record<string, string>): void {
  clearProxyEnvs()
  for (const [key, value] of Object.entries(overrides)) {
    savedProxyEnv.push([key, process.env[key]])
    process.env[key] = value
  }
}

function createProxySession(resolveProxy: ProxySession['resolveProxy']): ProxySession {
  return { resolveProxy, setProxy: vi.fn(async () => {}) }
}

afterEach(() => {
  setNetworkProxySettingsSource(null)
  setDefaultProxySessionResolver(null)
  vi.mocked(gitExecFileAsync).mockReset()
  while (savedProxyEnv.length > 0) {
    const entry = savedProxyEnv.pop()!
    if (entry[1] === undefined) {
      delete process.env[entry[0]]
    } else {
      process.env[entry[0]] = entry[1]
    }
  }
})

describe('plugin Git proxy precedence and NO_PROXY', () => {
  it('lets inherited HTTPS_PROXY win over Settings without querying system proxy', async () => {
    setProxyEnv({ HTTPS_PROXY: 'http://shell-proxy:8080' })
    const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7890')
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://settings-proxy:3128',
      httpProxyBypassRules: ''
    }))
    setDefaultProxySessionResolver(() => createProxySession(resolveProxy))
    vi.mocked(gitExecFileAsync).mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

    await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
      remoteUrl: CATALOG_URL
    })

    const env = vi.mocked(gitExecFileAsync).mock.calls[0]?.[1].env
    expect(env?.HTTPS_PROXY).toBe('http://shell-proxy:8080')
    expect(resolveProxy).not.toHaveBeenCalled()
  })

  it('keeps inherited corporate NO_PROXY for bypass checks and unions it with Settings bypass rules', async () => {
    setProxyEnv({ NO_PROXY: '.corp.internal' })
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://settings-proxy:3128',
      httpProxyBypassRules: 'localhost'
    }))
    vi.mocked(gitExecFileAsync).mockResolvedValue({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

    await runPluginGit(['ls-remote', CORP_URL, 'HEAD'], tmpdir(), undefined, undefined, {
      remoteUrl: CORP_URL
    })
    expect(vi.mocked(gitExecFileAsync).mock.calls[0]?.[1].env?.HTTPS_PROXY).toBeUndefined()
    expect(vi.mocked(gitExecFileAsync).mock.calls[0]?.[1].env?.NO_PROXY).toBe('.corp.internal')

    await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
      remoteUrl: CATALOG_URL
    })
    const catalogEnv = vi.mocked(gitExecFileAsync).mock.calls[1]?.[1].env
    expect(catalogEnv?.HTTPS_PROXY).toBe('http://settings-proxy:3128')
    expect(catalogEnv?.NO_PROXY).toBe('.corp.internal,localhost')
    expect(catalogEnv?.no_proxy).toBe('.corp.internal,localhost')
  })
})

describe('plugin Git Settings proxy and SOCKS5h rewriting', () => {
  it('forwards Settings proxy and rewrites injected socks5 URLs without altering inherited keys', async () => {
    setProxyEnv({ HTTP_PROXY: 'socks5://shell:1080' })
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'socks5://127.0.0.1:7891',
      httpProxyBypassRules: 'localhost'
    }))
    vi.mocked(gitExecFileAsync).mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

    await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
      remoteUrl: CATALOG_URL
    })

    const env = vi.mocked(gitExecFileAsync).mock.calls[0]?.[1].env
    expect(env?.HTTP_PROXY).toBe('socks5://shell:1080')
    expect(env?.HTTPS_PROXY).toBe('socks5h://127.0.0.1:7891')
    expect(env?.https_proxy).toBe('socks5h://127.0.0.1:7891')
    expect(env?.ALL_PROXY).toBe('socks5h://127.0.0.1:7891')
    expect(env?.NO_PROXY).toBe('localhost')
  })

  it('respects Settings httpProxyBypassRules for matching hosts', async () => {
    clearProxyEnvs()
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://settings-proxy:3128',
      httpProxyBypassRules: '*.github.com;github.com'
    }))
    vi.mocked(gitExecFileAsync).mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

    await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
      remoteUrl: CATALOG_URL
    })

    expect(vi.mocked(gitExecFileAsync).mock.calls[0]?.[1].env?.HTTPS_PROXY).toBeUndefined()
  })
})

describe('plugin Git OS system proxy and PAC failover', () => {
  it('retries PAC fallback on curl proxy connect errors and rewrites SOCKS5 to socks5h', async () => {
    clearProxyEnvs()
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: '', httpProxyBypassRules: '' }))
    setDefaultProxySessionResolver(() =>
      createProxySession(async () => 'PROXY primary:8080; SOCKS5 127.0.0.1:7891; DIRECT')
    )
    vi.mocked(gitExecFileAsync)
      .mockRejectedValueOnce(
        new Error(
          'fatal: Failed to connect to example.test:443 over proxy primary:8080 after 0 ms: Could not connect to server'
        )
      )
      .mockRejectedValueOnce(
        new Error('fatal: Failed to connect to 10.0.0.5 port 407: Connection refused')
      )
      .mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

    const output = await runPluginGit(
      ['ls-remote', CATALOG_URL, 'HEAD'],
      tmpdir(),
      undefined,
      undefined,
      { remoteUrl: CATALOG_URL }
    )

    expect(output).toBe(`${COMMIT}\tHEAD`)
    expect(gitExecFileAsync).toHaveBeenCalledTimes(3)
    expect(vi.mocked(gitExecFileAsync).mock.calls[0]?.[1].env?.HTTPS_PROXY).toBe(
      'http://primary:8080'
    )
    expect(vi.mocked(gitExecFileAsync).mock.calls[1]?.[1].env?.HTTPS_PROXY).toBe(
      'socks5h://127.0.0.1:7891'
    )
    expect(vi.mocked(gitExecFileAsync).mock.calls[2]?.[1].env?.HTTPS_PROXY).toBeUndefined()
  })

  it('does not retry PAC fallback on HTTP 407 proxy auth challenges', async () => {
    expect(
      shouldRetryPluginGitProxyError(
        'Failed to connect to example.test:443/407/repo over proxy 127.0.0.1 after 0 ms: Could not connect to server'
      )
    ).toBe(true)
    for (const authError of [
      'Received HTTP code 407 from proxy after CONNECT',
      'CONNECT tunnel failed, response 407',
      'HTTP/1.1 407 Proxy Authentication Required'
    ]) {
      expect(shouldRetryPluginGitProxyError(authError)).toBe(false)
    }

    clearProxyEnvs()
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: '', httpProxyBypassRules: '' }))
    setDefaultProxySessionResolver(() =>
      createProxySession(async () => 'PROXY primary:8080; DIRECT')
    )
    vi.mocked(gitExecFileAsync).mockRejectedValueOnce(
      new Error('fatal: Received HTTP code 407 from proxy after CONNECT')
    )

    await expect(
      runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
        remoteUrl: CATALOG_URL
      })
    ).rejects.toThrow(/407/)
    expect(gitExecFileAsync).toHaveBeenCalledTimes(1)
  })

  it('skips proxy resolution for SSH remotes and local Git commands', async () => {
    clearProxyEnvs()
    const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7890')
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://settings-proxy:3128',
      httpProxyBypassRules: ''
    }))
    setDefaultProxySessionResolver(() => createProxySession(resolveProxy))
    vi.mocked(gitExecFileAsync).mockResolvedValue({ stdout: 'git version 2.45.0\n', stderr: '' })

    await runPluginGit(['version'], tmpdir())
    await runPluginGit(
      ['ls-remote', 'ssh://git@github.com/stablyai/orca-community-plugins.git', 'HEAD'],
      tmpdir(),
      undefined,
      undefined,
      { remoteUrl: 'ssh://git@github.com/stablyai/orca-community-plugins.git' }
    )

    expect(vi.mocked(gitExecFileAsync).mock.calls[0]?.[1].env?.HTTPS_PROXY).toBeUndefined()
    expect(vi.mocked(gitExecFileAsync).mock.calls[1]?.[1].env?.HTTPS_PROXY).toBeUndefined()
    expect(resolveProxy).not.toHaveBeenCalled()
  })
})

describe('resolvePluginGitRefCommit insteadOf handling', () => {
  it('resolves Git insteadOf rewrites before selecting proxy and bypass rules', async () => {
    clearProxyEnvs()
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'http://corp-proxy.test:3128',
      httpProxyBypassRules: 'bypassed.test'
    }))

    for (const [inputUrl, effectiveUrl, expectedProxy] of [
      ['ssh://git@original.test/repo', 'https://mirror.test/repo', 'http://corp-proxy.test:3128'],
      ['https://original.test/repo', 'https://bypassed.test/repo', undefined],
      ['https://original.test/repo', 'ssh://git@mirror.test/repo', undefined]
    ] as const) {
      vi.mocked(gitExecFileAsync).mockReset()
      vi.mocked(gitExecFileAsync).mockImplementation(async (args) => ({
        stdout: args.includes('--get-url') ? `${effectiveUrl}\n` : `${COMMIT}\tHEAD\n`,
        stderr: ''
      }))

      expect(await resolvePluginGitRefCommit({ url: inputUrl, ref: '' })).toBe(COMMIT)
      const refCall = vi
        .mocked(gitExecFileAsync)
        .mock.calls.find(([args]) => !args.includes('--get-url'))
      expect(refCall?.[1].env?.HTTPS_PROXY).toBe(expectedProxy)
    }
  })
})
