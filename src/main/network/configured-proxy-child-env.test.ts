import { afterEach, describe, expect, it } from 'vitest'
import { setNetworkProxySettingsSource } from '../browser/network/execution-routes/browser-network-proxy-settings-source'
import {
  dropProxyEnvOverriddenBy,
  readInheritedBypassRules,
  withConfiguredProxyEnv,
  withSettingsProxyEnv
} from './configured-proxy-child-env'

const SETTINGS_PROXY = 'http://proxy.example:3128'

describe('withConfiguredProxyEnv', () => {
  afterEach(() => {
    setNetworkProxySettingsSource(null)
  })

  function configureSettingsProxy(): void {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: 'localhost;10.0.0.0/8'
    }))
  }

  it('keeps an inherited HTTPS_PROXY and does not add the Settings proxy', () => {
    configureSettingsProxy()
    const callerEnv = { PATH: '/usr/bin', HTTPS_PROXY: 'http://inherited:1234', NO_PROXY: '*' }

    expect(withConfiguredProxyEnv(callerEnv)).toBe(callerEnv)
  })

  it('detects inherited proxy keys case-insensitively', () => {
    configureSettingsProxy()
    const callerEnv = { Https_Proxy: 'http://inherited:1234' }

    expect(withConfiguredProxyEnv(callerEnv)).toBe(callerEnv)
  })

  it('unions inherited NO_PROXY entries with the Settings bypass list', () => {
    configureSettingsProxy()
    const env = withConfiguredProxyEnv({ no_proxy: 'corp.internal, localhost' })

    const expectedNoProxy = 'corp.internal,localhost,10.0.0.0/8'
    expect(env?.NO_PROXY).toBe(expectedNoProxy)
    expect(env?.no_proxy).toBe(expectedNoProxy)
  })

  it('applies the Settings proxy when nothing is inherited and handles mixed-case keys per platform', () => {
    configureSettingsProxy()
    const posixEnv = withConfiguredProxyEnv(
      { PATH: '/usr/bin', HTTPS_PROXY: '', No_Proxy: 'corp.internal' },
      undefined,
      'darwin'
    )
    expect(posixEnv).toMatchObject({
      PATH: '/usr/bin',
      HTTP_PROXY: SETTINGS_PROXY,
      HTTPS_PROXY: SETTINGS_PROXY,
      https_proxy: SETTINGS_PROXY,
      ALL_PROXY: SETTINGS_PROXY,
      NO_PROXY: 'localhost,10.0.0.0/8',
      no_proxy: 'localhost,10.0.0.0/8'
    })

    const winEnv = withConfiguredProxyEnv(
      {
        PATH: 'C:\\Windows',
        HTTPS_PROXY: '',
        Https_Proxy: '',
        No_Proxy: 'corp.internal localhost'
      },
      undefined,
      'win32'
    )
    expect(winEnv).toMatchObject({
      PATH: 'C:\\Windows',
      HTTP_PROXY: SETTINGS_PROXY,
      HTTPS_PROXY: SETTINGS_PROXY,
      https_proxy: SETTINGS_PROXY,
      ALL_PROXY: SETTINGS_PROXY,
      NO_PROXY: 'corp.internal,localhost,10.0.0.0/8',
      no_proxy: 'corp.internal,localhost,10.0.0.0/8'
    })
    expect(winEnv && 'Https_Proxy' in winEnv).toBe(false)
    expect(winEnv && 'No_Proxy' in winEnv).toBe(false)
  })

  it('skips socks:// and socks4:// proxies that glab cannot use', () => {
    const callerEnv = { PATH: '/usr/bin' }
    for (const httpProxyUrl of ['socks://proxy.example:1080', 'socks4://proxy.example:1080']) {
      setNetworkProxySettingsSource(() => ({ httpProxyUrl, httpProxyBypassRules: '' }))
      expect(withConfiguredProxyEnv(callerEnv)).toBe(callerEnv)
    }
  })

  it('applies a socks5:// Settings proxy', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: 'socks5://proxy.example:1080',
      httpProxyBypassRules: ''
    }))

    expect(withConfiguredProxyEnv({ PATH: '/usr/bin' })).toMatchObject({
      HTTPS_PROXY: 'socks5://proxy.example:1080',
      ALL_PROXY: 'socks5://proxy.example:1080'
    })
  })

  it('returns the caller env unchanged when no Settings proxy is configured', () => {
    const callerEnv = { PATH: '/usr/bin' }

    expect(withConfiguredProxyEnv(callerEnv)).toBe(callerEnv)
    setNetworkProxySettingsSource(() => ({ httpProxyUrl: '', httpProxyBypassRules: '' }))
    expect(withConfiguredProxyEnv(callerEnv)).toBe(callerEnv)
    expect(withConfiguredProxyEnv(undefined)).toBeUndefined()
  })
})

describe('withSettingsProxyEnv', () => {
  afterEach(() => {
    setNetworkProxySettingsSource(null)
  })

  it('lets the Settings proxy override an inherited one and keeps both bypass lists', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: 'localhost;10.0.0.0/8'
    }))

    const env = withSettingsProxyEnv({
      PATH: '/usr/bin',
      HTTPS_PROXY: 'http://inherited:1234',
      NO_PROXY: 'corp.internal'
    })

    expect(env).toMatchObject({
      PATH: '/usr/bin',
      HTTPS_PROXY: SETTINGS_PROXY,
      https_proxy: SETTINGS_PROXY,
      NO_PROXY: 'corp.internal,localhost,10.0.0.0/8,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104',
      no_proxy: 'corp.internal,localhost,10.0.0.0/8,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104'
    })
  })

  it('returns the caller env unchanged when no Settings proxy is configured', () => {
    const callerEnv = { PATH: '/usr/bin', HTTPS_PROXY: 'http://inherited:1234' }

    expect(withSettingsProxyEnv(callerEnv)).toBe(callerEnv)
    expect(withSettingsProxyEnv(undefined)).toBeUndefined()
  })

  it('keeps an inherited NO_PROXY when the Settings bypass list is empty', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: ''
    }))

    const env = withSettingsProxyEnv({ NO_PROXY: 'corp.internal' })

    expect(env).toMatchObject({
      HTTPS_PROXY: SETTINGS_PROXY,
      NO_PROXY: 'corp.internal,localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104',
      no_proxy: 'corp.internal,localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104'
    })
  })

  it('keeps the caller env when only bypass rules are set', () => {
    const callerEnv = { PATH: '/usr/bin' }
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: '',
      httpProxyBypassRules: 'corp.internal'
    }))

    expect(withSettingsProxyEnv(callerEnv)).toBe(callerEnv)
  })

  it('drops case-variant aliases on Windows so the Settings proxy wins', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: 'localhost'
    }))

    const env = withSettingsProxyEnv(
      { PATH: 'C:\\Windows', Https_Proxy: 'http://inherited:1234', No_Proxy: 'corp.internal' },
      undefined,
      'win32'
    )

    expect(env).toMatchObject({
      HTTPS_PROXY: SETTINGS_PROXY,
      NO_PROXY: 'corp.internal,localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104'
    })
    expect(env && 'Https_Proxy' in env).toBe(false)
    expect(env && 'No_Proxy' in env).toBe(false)
  })

  it('converts Settings wildcard bypass rules and keeps a lone inherited *', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: '*.internal'
    }))
    expect(withSettingsProxyEnv({ PATH: '/usr/bin' })).toMatchObject({
      NO_PROXY: '.internal,localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104'
    })

    expect(withSettingsProxyEnv({ PATH: '/usr/bin', NO_PROXY: '*' })).toMatchObject({
      NO_PROXY: '*'
    })
  })

  it('keeps a bare host in NO_PROXY for child processes', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: 'corp.example'
    }))

    expect(withSettingsProxyEnv({ PATH: '/usr/bin' })).toMatchObject({
      NO_PROXY: 'corp.example,localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104'
    })
  })

  it('merges both NO_PROXY spellings on POSIX', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: ''
    }))

    const env = withSettingsProxyEnv({ NO_PROXY: 'public.example', no_proxy: 'corp.internal' })

    expect(env).toMatchObject({
      NO_PROXY:
        'public.example,corp.internal,localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104'
    })
  })

  it('keeps inherited bypass entries beyond the Settings field limit', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: ''
    }))
    const inherited = `${'a.example,'.repeat(410)}corp.internal`

    const env = withSettingsProxyEnv({ NO_PROXY: inherited })

    expect(env?.NO_PROXY).toContain('corp.internal')
  })

  it('drops a wildcard inside a longer inherited list', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: ''
    }))

    const env = withSettingsProxyEnv({ NO_PROXY: '*,corp.internal' })

    expect(env?.NO_PROXY).toBe(
      'corp.internal,localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104'
    )
  })

  it('keeps a standalone wildcard in either inherited spelling', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: ''
    }))

    const env = withSettingsProxyEnv({ NO_PROXY: 'corp.internal', no_proxy: '*' })

    expect(env?.NO_PROXY).toBe('*')
  })

  it('does not treat a normalized or padded wildcard as a standalone wildcard', () => {
    setNetworkProxySettingsSource(() => ({
      httpProxyUrl: SETTINGS_PROXY,
      httpProxyBypassRules: ''
    }))

    const normalized = withSettingsProxyEnv({ NO_PROXY: ',* ,' })
    const padded = withSettingsProxyEnv({ NO_PROXY: ' * ' })

    expect(normalized?.NO_PROXY).toBe('localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104')
    expect(padded?.NO_PROXY).toBe('localhost,127.0.0.1,127.0.0.0/8,::1,::ffff:127.0.0.0/104')
  })

  it('drops the paired spelling when server env overrides one', () => {
    const env = { PATH: '/usr/bin', HTTPS_PROXY: 'http://settings', https_proxy: 'http://settings' }

    dropProxyEnvOverriddenBy(env, { HTTPS_PROXY: 'http://server' }, 'darwin')

    expect(env).toEqual({ PATH: '/usr/bin' })
  })

  it('reads the first non-empty inherited spelling unless merging is requested', () => {
    const env = { NO_PROXY: 'corp.internal', no_proxy: '*' }

    expect(readInheritedBypassRules(env, 'darwin')).toEqual(['corp.internal'])
    expect(readInheritedBypassRules(env, 'darwin', { mergeSpellings: true })).toEqual([
      'corp.internal',
      '*'
    ])
    expect(
      readInheritedBypassRules({ NO_PROXY: ' , ; ', no_proxy: 'corp.local' }, 'darwin')
    ).toEqual(['corp.local'])
  })
})
