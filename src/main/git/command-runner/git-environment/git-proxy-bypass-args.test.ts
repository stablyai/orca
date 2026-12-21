import { afterEach, expect, it } from 'vitest'
import { setNetworkProxySettingsSource } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { gitProxyEnvironment } from './git-proxy-bypass-args'

const bypassArgs = (): string[] => gitProxyEnvironment({}, 'darwin').bypassArgs

afterEach(() => {
  setNetworkProxySettingsSource(null)
})

it('emits exact per-URL proxies for rules NO_PROXY cannot match', () => {
  setNetworkProxySettingsSource(() => ({
    httpProxyUrl: 'http://proxy.example:3128',
    httpProxyBypassRules: 'corp.example;corp.example:80;https://api.example;https://a=b;*.internal'
  }))

  expect(bypassArgs()).toEqual([
    '-c',
    'http.http://corp.example:80.proxy=',
    '-c',
    'http.https://corp.example:80.proxy=',
    '-c',
    'http.https://api.example.proxy='
  ])
})

it('emits nothing when the Settings proxy is unset', () => {
  setNetworkProxySettingsSource(() => ({
    httpProxyUrl: '',
    httpProxyBypassRules: 'corp.example'
  }))

  expect(bypassArgs()).toEqual([])
})

it('moves a Windows overflow into GIT_CONFIG_PARAMETERS after inherited entries', () => {
  const rules = Array.from({ length: 600 }, (_, index) => `h${index}:1`).join(';')
  setNetworkProxySettingsSource(() => ({
    httpProxyUrl: 'http://proxy.example:3128',
    httpProxyBypassRules: rules
  }))

  const windows = gitProxyEnvironment(
    { PATH: '/bin', GIT_CONFIG_PARAMETERS: "'user.name'='probe'" },
    'win32'
  )

  expect(windows.bypassArgs).toEqual([])
  expect(Object.keys(windows.bypassEnv)).toEqual(['GIT_CONFIG_PARAMETERS'])
  expect(windows.bypassEnv.GIT_CONFIG_PARAMETERS).toMatch(
    /^'user\.name'='probe' 'http\.http:\/\/h0:1\.proxy=' 'http\.https:\/\/h0:1\.proxy='/
  )
  expect(windows.bypassEnv.GIT_CONFIG_PARAMETERS.split(' ')).toHaveLength(600 * 2 + 1)
  expect(gitProxyEnvironment({ PATH: '/bin' }, 'darwin').bypassArgs).toHaveLength(600 * 4)
})

it('emits both IPv6 spellings so either destination form matches', () => {
  setNetworkProxySettingsSource(() => ({
    httpProxyUrl: 'http://proxy.example:3128',
    httpProxyBypassRules: 'https://[2001:0db8:0:0:0:0:0:1]:8443'
  }))

  expect(bypassArgs()).toEqual([
    '-c',
    'http.https://[2001:0db8:0:0:0:0:0:1]:8443.proxy=',
    '-c',
    'http.https://[2001:db8::1]:8443.proxy='
  ])
})

it('reads Settings once for the environment and its arguments', () => {
  let reads = 0
  setNetworkProxySettingsSource(() => {
    reads += 1
    return { httpProxyUrl: 'http://proxy.example:3128', httpProxyBypassRules: 'corp.example:80' }
  })

  const proxy = gitProxyEnvironment({ PATH: '/usr/bin' })

  expect(reads).toBe(1)
  expect(proxy.env?.HTTPS_PROXY).toBe('http://proxy.example:3128')
  expect(proxy.bypassArgs).toEqual([
    '-c',
    'http.http://corp.example:80.proxy=',
    '-c',
    'http.https://corp.example:80.proxy='
  ])
})
