import { tmpdir } from 'node:os'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { setNetworkProxySettingsSource } from '../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { gitExecFileAsync } from '../../git/command-runner/git-exec-file'
import {
  setDefaultProxySessionResolver,
  type ProxySession
} from '../../network/electron-default-proxy-session'
import { resolvePluginGitProxyAttempts, shouldRetryPluginGitProxyError } from './plugin-git-process'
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

  it('lets inherited ALL_PROXY and all_proxy win over Settings and OS proxies', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7890')
    const settings = { httpProxyUrl: 'http://settings-proxy:3128', httpProxyBypassRules: '' }
    setNetworkProxySettingsSource(() => settings)
    setDefaultProxySessionResolver(() => createProxySession(resolveProxy))

    for (const [key, value] of [
      ['ALL_PROXY', 'socks5://shell-all:1080'],
      ['all_proxy', 'http://shell-lower-all:8080']
    ] as const) {
      setProxyEnv({ [key]: value })
      vi.mocked(gitExecFileAsync).mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

      await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
        remoteUrl: CATALOG_URL
      })

      const env = vi.mocked(gitExecFileAsync).mock.calls.at(-1)?.[1].env
      expect(env?.[key]).toBe(value)
      expect(env?.HTTPS_PROXY).toBeUndefined()
      expect(env?.https_proxy).toBeUndefined()
    }
    expect(resolveProxy).not.toHaveBeenCalled()

    const posixEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      all_proxy: 'socks5://posix-all:1080',
      no_proxy: '.corp.internal'
    }
    const posixAttempts = await resolvePluginGitProxyAttempts(posixEnv, CATALOG_URL, {
      settings,
      proxySession: createProxySession(resolveProxy),
      platform: 'linux'
    })
    expect(posixAttempts).toEqual([posixEnv])
    expect(resolveProxy).not.toHaveBeenCalled()
  })

  it('preserves POSIX lowercase no_proxy over uppercase NO_PROXY when both exist', async () => {
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      NO_PROXY: '.upper.internal',
      no_proxy: '.lower.internal'
    }
    const settings = {
      httpProxyUrl: 'http://settings-proxy:3128',
      httpProxyBypassRules: 'localhost'
    }

    const [proxied] = await resolvePluginGitProxyAttempts(baseEnv, CATALOG_URL, {
      settings,
      platform: 'linux'
    })
    expect(proxied?.HTTPS_PROXY).toBe('http://settings-proxy:3128')
    expect(proxied?.no_proxy).toBe('.lower.internal,localhost')
    expect(proxied?.NO_PROXY).toBe('.lower.internal,localhost')
    expect(proxied?.PATH).toBe('/usr/bin')

    const lowerBypassed = await resolvePluginGitProxyAttempts(
      baseEnv,
      'https://git.lower.internal/org/repo',
      { settings, platform: 'linux' }
    )
    expect(lowerBypassed).toEqual([baseEnv])

    const [upperNotBypassed] = await resolvePluginGitProxyAttempts(
      baseEnv,
      'https://git.upper.internal/org/repo',
      { settings, platform: 'linux' }
    )
    expect(upperNotBypassed?.HTTPS_PROXY).toBe('http://settings-proxy:3128')
    expect(upperNotBypassed?.no_proxy).toBe('.lower.internal,localhost')

    const pacAttempts = await resolvePluginGitProxyAttempts(baseEnv, CATALOG_URL, {
      settings: { httpProxyUrl: '', httpProxyBypassRules: '' },
      proxySession: createProxySession(async () => 'PROXY primary:8080; DIRECT'),
      platform: 'linux'
    })
    expect(pacAttempts).toHaveLength(2)
    expect(pacAttempts[0]?.HTTPS_PROXY).toBe('http://primary:8080')
    expect(pacAttempts[0]?.no_proxy).toBe('.lower.internal,localhost,127.0.0.1,::1')
    expect(pacAttempts[1]).toBe(baseEnv)
  })

  it('ignores port-qualified NO_PROXY entries during libcurl bypass checks while preserving them in env', async () => {
    const baseEnv: NodeJS.ProcessEnv = {
      PATH: '/usr/bin',
      NO_PROXY: 'github.com:443,.corp.internal'
    }
    const settings = {
      httpProxyUrl: 'http://settings-proxy:3128',
      httpProxyBypassRules: 'localhost'
    }

    const [proxied] = await resolvePluginGitProxyAttempts(baseEnv, CATALOG_URL, {
      settings,
      platform: 'linux'
    })
    expect(proxied?.HTTPS_PROXY).toBe('http://settings-proxy:3128')
    expect(proxied?.NO_PROXY).toBe('github.com:443,.corp.internal,localhost')
    expect(proxied?.no_proxy).toBe('github.com:443,.corp.internal,localhost')

    const [socks4Proxied] = await resolvePluginGitProxyAttempts(baseEnv, CATALOG_URL, {
      settings: { httpProxyUrl: 'socks4://127.0.0.1:1080', httpProxyBypassRules: 'localhost' },
      platform: 'linux'
    })
    expect(socks4Proxied?.HTTPS_PROXY).toBe('socks4a://127.0.0.1:1080')
    expect(socks4Proxied?.NO_PROXY).toBe('github.com:443,.corp.internal,localhost')

    const bypassed = await resolvePluginGitProxyAttempts(baseEnv, CORP_URL, {
      settings,
      platform: 'linux'
    })
    expect(bypassed).toEqual([baseEnv])

    const [bracketedIpv6Ignored] = await resolvePluginGitProxyAttempts(
      { PATH: '/usr/bin', NO_PROXY: '[::1]:443' },
      'https://[::1]/org/repo',
      {
        settings: { httpProxyUrl: '', httpProxyBypassRules: '' },
        proxySession: createProxySession(async () => 'PROXY primary:8080'),
        platform: 'linux'
      }
    )
    expect(bracketedIpv6Ignored?.HTTPS_PROXY).toBe('http://primary:8080')
    expect(bracketedIpv6Ignored?.NO_PROXY).toContain('[::1]:443')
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

  it('forwards Settings socks4 and socks4a proxies as socks4a while honoring bypasses', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7890')
    setDefaultProxySessionResolver(() => createProxySession(resolveProxy))

    for (const httpProxyUrl of ['socks4://127.0.0.1:1080', 'socks4a://127.0.0.1:1080']) {
      setProxyEnv({ HTTP_PROXY: 'socks4://shell:1080', NO_PROXY: '.corp.internal' })
      setNetworkProxySettingsSource(() => ({
        httpProxyUrl,
        httpProxyBypassRules: 'localhost'
      }))
      vi.mocked(gitExecFileAsync).mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

      await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
        remoteUrl: CATALOG_URL
      })

      const env = vi.mocked(gitExecFileAsync).mock.calls.at(-1)?.[1].env
      expect(env?.HTTP_PROXY).toBe('socks4://shell:1080')
      expect(env?.HTTPS_PROXY).toBe('socks4a://127.0.0.1:1080')
      expect(env?.https_proxy).toBe('socks4a://127.0.0.1:1080')
      expect(env?.ALL_PROXY).toBe('socks4a://127.0.0.1:1080')
      expect(env?.all_proxy).toBe('socks4a://127.0.0.1:1080')
      expect(env?.NO_PROXY).toBe('.corp.internal,localhost')
      expect(env?.no_proxy).toBe('.corp.internal,localhost')
    }

    clearProxyEnvs()
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'socks4://127.0.0.1:1080',
      httpProxyBypassRules: '*.github.com;github.com'
    }))
    vi.mocked(gitExecFileAsync).mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

    await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
      remoteUrl: CATALOG_URL
    })

    expect(vi.mocked(gitExecFileAsync).mock.calls.at(-1)?.[1].env?.HTTPS_PROXY).toBeUndefined()
    expect(resolveProxy).not.toHaveBeenCalled()

    const posixBypassed = await resolvePluginGitProxyAttempts(
      { NO_PROXY: '.upper.internal', no_proxy: '.corp.internal' },
      CORP_URL,
      {
        settings: { httpProxyUrl: 'socks4://127.0.0.1:1080', httpProxyBypassRules: '' },
        proxySession: createProxySession(resolveProxy),
        platform: 'linux'
      }
    )
    expect(posixBypassed[0]?.HTTPS_PROXY).toBeUndefined()
    expect(resolveProxy).not.toHaveBeenCalled()
  })

  it('forwards Settings bare socks:// proxies as socks5h while honoring bypasses and allowed protocols', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7890')
    const session = createProxySession(resolveProxy)
    setDefaultProxySessionResolver(() => session)

    for (const [httpProxyUrl, expectedProxy] of [
      ['socks://127.0.0.1:1080', 'socks5h://127.0.0.1:1080'],
      ['SOCKS://user:pass@127.0.0.1:1080', 'socks5h://user:pass@127.0.0.1:1080']
    ] as const) {
      setProxyEnv({ HTTP_PROXY: 'socks5://shell:1080', NO_PROXY: 'github.com:443,.corp.internal' })
      setNetworkProxySettingsSource(() => ({
        httpProxyUrl,
        httpProxyBypassRules: 'localhost'
      }))
      vi.mocked(gitExecFileAsync).mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

      await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
        remoteUrl: CATALOG_URL
      })

      const env = vi.mocked(gitExecFileAsync).mock.calls.at(-1)?.[1].env
      expect(env?.HTTP_PROXY).toBe('socks5://shell:1080')
      expect(env?.HTTPS_PROXY).toBe(expectedProxy)
      expect(env?.https_proxy).toBe(expectedProxy)
      expect(env?.ALL_PROXY).toBe(expectedProxy)
      expect(env?.all_proxy).toBe(expectedProxy)
      expect(env?.NO_PROXY).toBe('github.com:443,.corp.internal,localhost')
      expect(env?.no_proxy).toBe('github.com:443,.corp.internal,localhost')
    }

    clearProxyEnvs()
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'socks://127.0.0.1:1080',
      httpProxyBypassRules: '*.github.com;github.com'
    }))
    vi.mocked(gitExecFileAsync).mockResolvedValueOnce({ stdout: `${COMMIT}\tHEAD\n`, stderr: '' })

    await runPluginGit(['ls-remote', CATALOG_URL, 'HEAD'], tmpdir(), undefined, undefined, {
      remoteUrl: CATALOG_URL
    })
    expect(vi.mocked(gitExecFileAsync).mock.calls.at(-1)?.[1].env?.HTTPS_PROXY).toBeUndefined()

    const posixBypassed = await resolvePluginGitProxyAttempts(
      { NO_PROXY: '.upper.internal', no_proxy: '.corp.internal' },
      CORP_URL,
      {
        settings: { httpProxyUrl: 'socks://127.0.0.1:1080', httpProxyBypassRules: '' },
        proxySession: session,
        platform: 'linux'
      }
    )
    expect(posixBypassed[0]?.HTTPS_PROXY).toBeUndefined()

    const disallowedHttpEnv: NodeJS.ProcessEnv = { GIT_ALLOW_PROTOCOL: 'https:ssh' }
    expect(
      await resolvePluginGitProxyAttempts(disallowedHttpEnv, 'http://example.test/org/repo', {
        settings: { httpProxyUrl: 'socks://127.0.0.1:1080', httpProxyBypassRules: '' },
        proxySession: session
      })
    ).toEqual([disallowedHttpEnv])
    expect(resolveProxy).not.toHaveBeenCalled()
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

  it('gates PAC proxy lookup with pluginGitAllowedProtocols', async () => {
    const resolveProxy = vi.fn(async () => 'PROXY 127.0.0.1:7890')
    const session = createProxySession(resolveProxy)
    const settings = { httpProxyUrl: '', httpProxyBypassRules: '' }

    const httpEnv: NodeJS.ProcessEnv = { GIT_ALLOW_PROTOCOL: 'https:ssh' }
    expect(
      await resolvePluginGitProxyAttempts(httpEnv, 'http://example.test/org/repo', {
        settings,
        proxySession: session
      })
    ).toEqual([httpEnv])

    const sshOnlyEnv: NodeJS.ProcessEnv = { GIT_ALLOW_PROTOCOL: 'ssh' }
    expect(
      await resolvePluginGitProxyAttempts(sshOnlyEnv, CATALOG_URL, {
        settings,
        proxySession: session
      })
    ).toEqual([sshOnlyEnv])

    const emptyAllowEnv: NodeJS.ProcessEnv = { GIT_ALLOW_PROTOCOL: '' }
    expect(
      await resolvePluginGitProxyAttempts(emptyAllowEnv, CATALOG_URL, {
        settings,
        proxySession: session
      })
    ).toEqual([emptyAllowEnv])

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
