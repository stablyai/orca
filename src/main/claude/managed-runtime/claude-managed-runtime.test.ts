import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { PROXY_ENVIRONMENT_KEYS } from '../../../shared/network/network-proxy'
import { setMainHttpClient } from '../../network/http-client'
import {
  claudeUpdateChannel,
  fetchClaudeManagedRuntimeUrl,
  setClaudeManagedRuntimeAgentEnvSource
} from './claude-managed-runtime'

describe('claudeUpdateChannel', () => {
  let configDir: string

  beforeEach(() => {
    for (const key of PROXY_ENVIRONMENT_KEYS) {
      vi.stubEnv(key, '')
    }
    configDir = mkdtempSync(join(tmpdir(), 'claude-update-channel-'))
  })

  afterEach(() => {
    setClaudeManagedRuntimeAgentEnvSource(null)
    setMainHttpClient(null)
    vi.unstubAllEnvs()
    rmSync(configDir, { recursive: true, force: true })
  })

  it('reads the channel from a settings.json saved with a UTF-8 BOM', async () => {
    writeFileSync(
      join(configDir, 'settings.json'),
      `\uFEFF${JSON.stringify({ autoUpdatesChannel: 'stable' })}`
    )

    // win32 resolves managed settings under PROGRAMFILES, so the host's real file is never read.
    const env = { CLAUDE_CONFIG_DIR: configDir, PROGRAMFILES: configDir }
    expect(await claudeUpdateChannel(env, 'win32')).toBe('stable')
  })

  it('routes Claude runtime downloads through settings.json or agentEnv proxy and fails closed without proxy transport', async () => {
    const env = { CLAUDE_CONFIG_DIR: configDir, PROGRAMFILES: configDir }
    const routed: { proxy: unknown; url: string; bypassRuleStyle?: string }[] = []
    const directFetch = vi.fn(async () => new Response('direct'))
    setMainHttpClient({
      appliesConfiguredProxy: true,
      fetch: directFetch,
      fetchThroughProxy: async (proxy, url, _init, opts) => {
        routed.push({ proxy, url, bypassRuleStyle: opts?.bypassRuleStyle })
        return new Response('proxied')
      },
      proxySession: () => null
    })

    writeFileSync(
      join(configDir, 'settings.json'),
      JSON.stringify({
        env: { HTTPS_PROXY: 'http://127.0.0.1:8787', NO_PROXY: 'localhost,.internal' }
      })
    )
    const fromSettings = await fetchClaudeManagedRuntimeUrl(
      'https://downloads.claude.ai/claude-code-releases/stable',
      undefined,
      { env, platform: 'win32' }
    )
    expect(await fromSettings.text()).toBe('proxied')
    expect(routed).toEqual([
      {
        proxy: {
          httpProxyUrl: 'http://127.0.0.1:8787',
          httpProxyBypassRules: 'localhost;.internal'
        },
        url: 'https://downloads.claude.ai/claude-code-releases/stable',
        bypassRuleStyle: 'no-proxy'
      }
    ])
    expect(directFetch).not.toHaveBeenCalled()

    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({}))
    const fromAgentEnv = await fetchClaudeManagedRuntimeUrl(
      'https://downloads.claude.ai/claude-code-releases/2.1.0/manifest.json',
      undefined,
      {
        env,
        platform: 'win32',
        networkProxySettings: { httpProxyUrl: 'http://127.0.0.1:8080' },
        agentEnv: { HTTPS_PROXY: 'http://127.0.0.1:8787' }
      }
    )
    expect(await fromAgentEnv.text()).toBe('proxied')
    expect(routed[1]).toEqual({
      proxy: { httpProxyUrl: 'http://127.0.0.1:8787', httpProxyBypassRules: '' },
      url: 'https://downloads.claude.ai/claude-code-releases/2.1.0/manifest.json',
      bypassRuleStyle: 'no-proxy'
    })

    setMainHttpClient({ fetch: directFetch, proxySession: () => null })
    await expect(
      fetchClaudeManagedRuntimeUrl(
        'https://downloads.claude.ai/claude-code-releases/stable',
        undefined,
        { env, platform: 'win32', agentEnv: { HTTPS_PROXY: 'http://127.0.0.1:8787' } }
      )
    ).rejects.toThrow('cannot enforce')
    expect(directFetch).not.toHaveBeenCalled()
  })

  it('honors agentEnv CLAUDE_CONFIG_DIR and routes headless equal-value HTTP_PROXY through fetchThroughProxy', async () => {
    const customDir = mkdtempSync(join(tmpdir(), 'claude-custom-dir-'))
    try {
      writeFileSync(
        join(configDir, 'settings.json'),
        JSON.stringify({ env: { HTTPS_PROXY: 'http://127.0.0.1:7001' } })
      )
      writeFileSync(
        join(customDir, 'settings.json'),
        // Unknown channel values must not drop the file's proxy env.
        JSON.stringify({
          autoUpdatesChannel: 'beta',
          env: { HTTP_PROXY: 'http://127.0.0.1:8787' }
        })
      )
      const routed: unknown[] = []
      const directFetch = vi.fn(async () => new Response('direct'))
      setMainHttpClient({
        appliesConfiguredProxy: false,
        fetch: directFetch,
        fetchThroughProxy: async (proxy) => {
          routed.push(proxy)
          return new Response('proxied')
        },
        proxySession: () => null
      })

      const res = await fetchClaudeManagedRuntimeUrl(
        'https://downloads.claude.ai/claude-code-releases/stable',
        undefined,
        {
          env: {
            CLAUDE_CONFIG_DIR: configDir,
            PROGRAMFILES: configDir,
            HTTP_PROXY: 'http://127.0.0.1:8787'
          },
          platform: 'win32',
          agentEnv: { CLAUDE_CONFIG_DIR: customDir }
        }
      )
      expect(await res.text()).toBe('proxied')
      expect(routed).toEqual([{ httpProxyUrl: 'http://127.0.0.1:8787', httpProxyBypassRules: '' }])
      expect(directFetch).not.toHaveBeenCalled()
    } finally {
      rmSync(customDir, { recursive: true, force: true })
    }
  })

  it('enforces explicit direct opt-out and fails closed on headless equal-value SOCKS proxy', async () => {
    const env = { CLAUDE_CONFIG_DIR: configDir, PROGRAMFILES: configDir }
    writeFileSync(join(configDir, 'settings.json'), JSON.stringify({}))
    const appWideFetch = vi.fn(async () => new Response('app-wide'))
    const directFetch = vi.fn(async () => new Response('direct'))
    const proxiedFetch = vi.fn(async () => new Response('proxied'))
    setMainHttpClient({
      appliesConfiguredProxy: true,
      fetch: appWideFetch,
      fetchThroughProxy: proxiedFetch,
      fetchDirect: directFetch,
      proxySession: () => null
    })

    const res = await fetchClaudeManagedRuntimeUrl(
      'https://downloads.claude.ai/claude-code-releases/stable',
      undefined,
      {
        env,
        platform: 'win32',
        networkProxySettings: { httpProxyUrl: 'http://127.0.0.1:8080' },
        agentEnv: { HTTPS_PROXY: '' }
      }
    )
    expect(await res.text()).toBe('direct')
    expect(directFetch).toHaveBeenCalledTimes(1)
    expect(appWideFetch).not.toHaveBeenCalled()
    expect(proxiedFetch).not.toHaveBeenCalled()

    setMainHttpClient({
      appliesConfiguredProxy: true,
      fetch: appWideFetch,
      fetchThroughProxy: proxiedFetch,
      proxySession: () => null
    })
    await expect(
      fetchClaudeManagedRuntimeUrl(
        'https://downloads.claude.ai/claude-code-releases/stable',
        undefined,
        {
          env,
          platform: 'win32',
          networkProxySettings: { httpProxyUrl: 'http://127.0.0.1:8080' },
          agentEnv: { HTTPS_PROXY: '' }
        }
      )
    ).rejects.toThrow('cannot enforce')
    expect(appWideFetch).not.toHaveBeenCalled()

    setMainHttpClient(null)
    await expect(
      fetchClaudeManagedRuntimeUrl(
        'https://downloads.claude.ai/claude-code-releases/stable',
        undefined,
        {
          env: { ...env, HTTPS_PROXY: 'socks5://127.0.0.1:1080' },
          platform: 'linux',
          agentEnv: { HTTPS_PROXY: 'socks5://127.0.0.1:1080' }
        }
      )
    ).rejects.toThrow('Unsupported proxy protocol')
  })
})
