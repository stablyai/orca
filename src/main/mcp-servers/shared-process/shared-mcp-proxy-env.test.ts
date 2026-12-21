import { expect, it } from 'vitest'
import type { NetworkProxySettings } from '../../../shared/network/network-proxy'
import type { McpCommandServer } from '../mcp-shared-process-servers'
import { mcpProxyFingerprint } from './shared-mcp-proxy-env'

const server = (env?: Record<string, string>): McpCommandServer => ({
  name: 'probe',
  command: 'node',
  args: [],
  env
})

const settings = (httpProxyUrl: string): NetworkProxySettings => ({
  httpProxyUrl,
  httpProxyBypassRules: ''
})

const base = { PATH: '/usr/bin', https_proxy: 'http://inherited:1' }

it('restarts only when the Settings proxy or a server override changes', () => {
  const before = mcpProxyFingerprint(server(), settings('http://a:1'), base)

  expect(mcpProxyFingerprint(server(), settings('http://a:2'), base)).not.toBe(before)
  // The Settings proxy replaces an inherited one.
  expect(mcpProxyFingerprint(server(), settings('http://a:1'), { PATH: '/opt/bin' })).toBe(before)
  expect(mcpProxyFingerprint(server(), settings('http://a:1'), { ...base, EDITOR: 'vi' })).toBe(
    before
  )
})

it('reads a server override as the environment it replaces both spellings with', () => {
  const override = { HTTPS_PROXY: 'http://server:9' }
  const overridden = mcpProxyFingerprint(server(override), null, {
    http_proxy: 'http://inherited:1',
    https_proxy: 'http://inherited:2'
  })
  const resolved = mcpProxyFingerprint(server(override), null, {
    http_proxy: 'http://inherited:1'
  })

  expect(overridden).toBe(resolved)
})

it('folds proxy spelling case on Windows but not elsewhere', () => {
  const lower = { path: 'C:\\', https_proxy: 'http://a:1', no_proxy: 'corp.example' }
  const upper = { PATH: 'C:\\', HTTPS_PROXY: 'http://a:1', NO_PROXY: 'corp.example' }

  expect(mcpProxyFingerprint(server(), null, lower, 'win32')).toBe(
    mcpProxyFingerprint(server(), null, upper, 'win32')
  )
  expect(mcpProxyFingerprint(server(), null, lower, 'darwin')).not.toBe(
    mcpProxyFingerprint(server(), null, upper, 'darwin')
  )
})
