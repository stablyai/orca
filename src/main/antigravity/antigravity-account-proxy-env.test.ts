import { describe, expect, it } from 'vitest'
import {
  ANTIGRAVITY_LOOPBACK_NO_PROXY,
  AntigravityAccountProxyError,
  applyAntigravityAccountProxyEnv,
  resolveStoredAntigravityAccountProxy
} from './antigravity-account-proxy-env'

describe('antigravity-account-proxy-env', () => {
  it('returns env unchanged when no proxy is configured', () => {
    const result = applyAntigravityAccountProxyEnv(
      { HTTP_PROXY: 'http://global:8080', NO_PROXY: '.corp.local', PATH: '/usr/bin' },
      ['REMOVED'],
      null,
      'linux'
    )
    expect(result).toEqual({
      env: { HTTP_PROXY: 'http://global:8080', NO_PROXY: '.corp.local', PATH: '/usr/bin' },
      envToDelete: ['REMOVED']
    })
  })

  it('unconditionally overrides inherited proxy vars and NEVER inherits shell NO_PROXY on POSIX', () => {
    const proxy = resolveStoredAntigravityAccountProxy({
      proxyUrl: 'socks5h://user:secret@1.2.3.4:1080',
      proxyBypassRules: '.corp.local;10.0.0.0/8'
    })
    expect(proxy).toEqual({
      kind: 'configured',
      proxyUrl: 'socks5h://user:secret@1.2.3.4:1080',
      bypassRules: ['.corp.local', '10.0.0.0/8'],
      redacted: 'socks5h://***:***@1.2.3.4:1080'
    })
    const result = applyAntigravityAccountProxyEnv(
      {
        HTTP_PROXY: 'http://global:8080',
        https_proxy: 'http://global:8080',
        ALL_PROXY: 'socks5://shell:1080',
        NO_PROXY: '*,evil-bypass.com,.shell.internal',
        no_proxy: '.other.internal',
        KEEP: '1'
      },
      ['HTTP_PROXY', 'OTHER'],
      proxy,
      'linux'
    )
    const expectedNoProxy = `${ANTIGRAVITY_LOOPBACK_NO_PROXY.join(',')},.corp.local,10.0.0.0/8`
    expect(result.env).toEqual({
      KEEP: '1',
      HTTP_PROXY: 'socks5h://user:secret@1.2.3.4:1080',
      http_proxy: 'socks5h://user:secret@1.2.3.4:1080',
      HTTPS_PROXY: 'socks5h://user:secret@1.2.3.4:1080',
      https_proxy: 'socks5h://user:secret@1.2.3.4:1080',
      ALL_PROXY: 'socks5h://user:secret@1.2.3.4:1080',
      all_proxy: 'socks5h://user:secret@1.2.3.4:1080',
      NO_PROXY: expectedNoProxy,
      no_proxy: expectedNoProxy
    })
    expect(result.env.NO_PROXY).not.toContain('evil-bypass.com')
    expect(result.env.NO_PROXY).not.toContain('*')
    expect(result.envToDelete).toEqual(['OTHER'])
  })

  it('scrubs Windows alternate-case proxy keys into envToDelete', () => {
    const proxy = resolveStoredAntigravityAccountProxy({
      proxyUrl: 'http://proxy.internal:3128'
    })
    const result = applyAntigravityAccountProxyEnv(
      {
        Http_Proxy: 'http://stale:8080',
        Https_Proxy: 'http://stale:8080',
        All_Proxy: 'http://stale:8080',
        No_Proxy: 'stale.internal'
      },
      [],
      proxy,
      'win32'
    )
    expect(result.env.Http_Proxy).toBeUndefined()
    expect(result.env.No_Proxy).toBeUndefined()
    expect(result.env.HTTP_PROXY).toBe('http://proxy.internal:3128')
    expect(result.env.NO_PROXY).toBe('localhost,127.0.0.1,::1')
    expect(new Set(result.envToDelete)).toEqual(
      new Set(['Http_Proxy', 'Https_Proxy', 'All_Proxy', 'No_Proxy'])
    )
  })

  it('fails closed with AntigravityAccountProxyError on invalid proxy', () => {
    const invalid = resolveStoredAntigravityAccountProxy({ proxyInvalid: true })
    expect(invalid?.kind).toBe('invalid')
    expect(() => applyAntigravityAccountProxyEnv({ PATH: '/usr/bin' }, [], invalid)).toThrow(
      AntigravityAccountProxyError
    )
    expect(() =>
      applyAntigravityAccountProxyEnv({}, [], {
        kind: 'configured',
        proxyUrl: 'socks4://1.2.3.4:1080',
        bypassRules: [],
        redacted: '[invalid proxy]'
      })
    ).toThrow(AntigravityAccountProxyError)
  })
})
