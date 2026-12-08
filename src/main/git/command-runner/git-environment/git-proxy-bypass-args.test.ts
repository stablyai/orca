import { afterEach, expect, it } from 'vitest'
import { setNetworkProxySettingsSource } from '../../../browser/network/execution-routes/browser-network-proxy-settings-source'
import { gitProxyBypassConfigArgs } from './git-proxy-bypass-args'

afterEach(() => {
  setNetworkProxySettingsSource(null)
})

it('emits exact per-URL proxies for rules NO_PROXY cannot match', () => {
  setNetworkProxySettingsSource(() => ({
    httpProxyUrl: 'http://proxy.example:3128',
    httpProxyBypassRules: 'corp.example;corp.example:80;https://api.example;*.internal'
  }))

  expect(gitProxyBypassConfigArgs()).toEqual([
    '-c',
    'http.http://corp.example.proxy=',
    '-c',
    'http.https://corp.example.proxy=',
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
