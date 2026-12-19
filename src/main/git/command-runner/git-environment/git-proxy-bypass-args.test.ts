import { afterEach, expect, it } from 'vitest'
import { setNetworkProxySettingsSource } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { gitProxyBypassConfigArgs, gitProxyEnvironment } from './git-proxy-bypass-args'

afterEach(() => {
  setNetworkProxySettingsSource(null)
})

it('emits exact per-URL proxies for rules NO_PROXY cannot match', () => {
  setNetworkProxySettingsSource(() => ({
    httpProxyUrl: 'http://proxy.example:3128',
    httpProxyBypassRules: 'corp.example;corp.example:80;https://api.example;https://a=b;*.internal'
  }))

  expect(gitProxyBypassConfigArgs()).toEqual([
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

  expect(gitProxyBypassConfigArgs()).toEqual([])
})

it('keeps the argument fragment within the Windows command-line budget', () => {
  const rules = Array.from({ length: 600 }, (_, index) => `h${index}:1`).join(';')
  setNetworkProxySettingsSource(() => ({
    httpProxyUrl: 'http://proxy.example:3128',
    httpProxyBypassRules: rules
  }))

  const args = gitProxyBypassConfigArgs()

  expect(args.join(' ').length).toBeLessThanOrEqual(24_000)
  expect(args.length).toBeGreaterThan(0)
  expect(args.length).toBeLessThan(600 * 4)
  expect(args.length % 2).toBe(0)
  for (let index = 0; index < args.length; index += 2) {
    expect(args[index]).toBe('-c')
  }
})

it('keeps the IPv6 spelling the rule was written with', () => {
  setNetworkProxySettingsSource(() => ({
    httpProxyUrl: 'http://proxy.example:3128',
    httpProxyBypassRules: 'https://[2001:0db8:0:0:0:0:0:1]:8443'
  }))

  expect(gitProxyBypassConfigArgs()).toEqual([
    '-c',
    'http.https://[2001:0db8:0:0:0:0:0:1]:8443.proxy='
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
