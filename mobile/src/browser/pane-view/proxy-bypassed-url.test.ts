import { describe, expect, it } from 'vitest'
import { isProxyBypassedBrowserUrl } from './proxy-bypassed-url'

describe('isProxyBypassedBrowserUrl', () => {
  it('flags loopback, wildcard and private addresses, and leaves names and public addresses to the proxy', () => {
    const bypassed = [
      'http://localhost:3000/',
      'http://LOCALHOST./x',
      'https://app.localhost/',
      'http://127.0.0.1:8080',
      'http://127.45.6.7/',
      'http://0.0.0.0:4000/',
      'http://[::1]:5173/',
      'http://[::]:4000/',
      'http://[::ffff:127.0.0.1]/',
      'http://[::ffff:192.168.0.7]/',
      'http://192.168.0.7:8765/fixture.html',
      'http://10.0.0.5/',
      'http://172.16.4.2/',
      'http://172.31.255.255/',
      'http://100.101.102.103/',
      'http://169.254.10.1/',
      'http://[fd12:3456::1]/',
      'http://[fe80::1]/'
    ]
    const proxied = [
      'https://example.com/',
      'https://1.1.1.1/',
      'http://172.32.0.1/',
      'http://100.128.0.1/',
      'http://128.0.0.1/',
      'http://bigclouds-macbook-pro.local:8765/',
      'http://localhost.example.com/',
      'http://fdab.example.com/',
      'file:///Users/me/fixture.html',
      'about:blank',
      'not a url'
    ]
    expect(bypassed.filter((url) => !isProxyBypassedBrowserUrl(url))).toEqual([])
    expect(proxied.filter((url) => isProxyBypassedBrowserUrl(url))).toEqual([])
  })
})
