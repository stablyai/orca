import { expect, it } from 'vitest'
import { isLocalNetworkEndpoint, pairedRemotePath } from './host-direct-routes'

it('keeps private LAN candidates separate from the paired tunnel or Tailscale address', () => {
  const gateway = 'wss://desktop.example.org/orca'
  const lan = 'ws://192.168.1.8:6768'
  const tailnet = 'ws://100.101.1.2:6768'
  expect(pairedRemotePath({ endpoint: gateway })).toBe('fallback')
  expect(pairedRemotePath({ endpoint: tailnet })).toBe('tailscale')
  expect(pairedRemotePath({ endpoint: lan })).toBeNull()
  expect(pairedRemotePath({ endpoint: gateway, directEndpointOrigin: 'manual' })).toBeNull()
  expect(isLocalNetworkEndpoint(lan)).toBe(true)
  expect(isLocalNetworkEndpoint(gateway)).toBe(false)
  expect(isLocalNetworkEndpoint(tailnet)).toBe(false)
})

it('does not promote unsafe URLs to automatic remote or learned LAN routes', () => {
  for (const endpoint of [
    'wss://user:secret@desk.example.test/orca',
    'wss://desk.example.test/orca?token=secret',
    'wss://desk.example.test/orca#secret',
    'ws://192.168.0.2:6768/private',
    'ws://192.168.0.2:6768?token=secret',
    'wss://[::ffff:7f00:1]:6768',
    'wss://169.254.1.2:6768',
    'wss://0.0.0.0:6768'
  ]) {
    expect(pairedRemotePath({ endpoint })).toBeNull()
    expect(isLocalNetworkEndpoint(endpoint)).toBe(false)
  }
})
