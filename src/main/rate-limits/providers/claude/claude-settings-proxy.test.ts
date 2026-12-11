import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readClaudeSettingsProxy } from './claude-settings-proxy'

const managedSettings = vi.hoisted(() => ({ path: '' }))
vi.mock('../../../claude/configuration/claude-managed-settings-file', () => ({
  claudeManagedSettingsFile: () => managedSettings.path
}))

const PROXY_ENV_NAMES = ['https_proxy', 'HTTPS_PROXY', 'http_proxy', 'HTTP_PROXY']
const NO_PROXY_ENV_NAMES = ['no_proxy', 'NO_PROXY']
const appProxy = { httpProxyUrl: 'http://proxy.corp:8080', httpProxyCaPath: '/abs/ca.pem' }
let configDir = ''

function writeSettingsEnv(env: Record<string, string>): void {
  writeFileSync(join(configDir, 'settings.json'), JSON.stringify({ env }))
}

beforeEach(() => {
  configDir = mkdtempSync(join(tmpdir(), 'orca-claude-settings-proxy-'))
  managedSettings.path = join(configDir, 'missing-managed-settings.json')
  for (const name of [...PROXY_ENV_NAMES, ...NO_PROXY_ENV_NAMES]) {
    vi.stubEnv(name, '')
  }
})

afterEach(() => {
  vi.unstubAllEnvs()
  rmSync(configDir, { recursive: true, force: true })
})

describe('readClaudeSettingsProxy', () => {
  it('keeps the app proxy CA when settings.json only changes NO_PROXY', async () => {
    writeSettingsEnv({ NO_PROXY: 'localhost' })
    const proxy = await readClaudeSettingsProxy(configDir, appProxy)
    expect(proxy?.httpProxyUrl).toBe('http://proxy.corp:8080')
    expect(proxy?.httpProxyBypassRules).toContain('localhost')
    expect(proxy?.httpProxyCaPath).toBe('/abs/ca.pem')
  })

  it('does not carry the app proxy CA to a different proxy named in settings.json', async () => {
    writeSettingsEnv({ HTTPS_PROXY: 'http://other.corp:3128' })
    const proxy = await readClaudeSettingsProxy(configDir, appProxy)
    expect(proxy?.httpProxyUrl).toBe('http://other.corp:3128')
    expect(proxy).not.toHaveProperty('httpProxyCaPath')
  })
})
