import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '../../shared/orca-profiles/constants'
import { type Cleanups, listen } from '../network/node-env-proxy-fetch.test-fixture'
import type { SettingsAppliedListener } from '../persistence/loading-store/profile-preferences/settings-applied-listeners'
import * as loginShell from '../startup/shell-environment/login-shell-environment'
import * as shellCache from '../startup/shell-environment/login-shell-environment-cache'
import { checkDshGateway } from './check-dsh-gateway'

const cleanups: Cleanups = []
afterEach(async () => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

async function gatewayFixture() {
  const received: (string | undefined)[] = []
  const port = await listen(
    createServer((req, res) => {
      received.push(req.headers.authorization)
      res.end(JSON.stringify({ data: [{ id: 'test' }] }))
    }),
    cleanups
  )
  const settings = getDefaultSettings(tmpdir())
  settings.agentDefaultEnv = { dsh: { ORCA_DSH_GATEWAY_API_KEY: 'gateway-test-only' } }
  settings.dshLocalGateway = {
    enabled: true,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    api: 'openai-completions',
    model: 'test'
  }
  const listeners = new Set<SettingsAppliedListener>()
  const store = {
    getSettings: () => settings,
    onSettingsApplied(listener: SettingsAppliedListener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  }
  const check = (configKey?: string, confirm = async () => true) =>
    checkDshGateway(store, configKey ? { configKey, confirm } : undefined)
  return { settings, gateway: settings.dshLocalGateway, received, listeners, check }
}

it('sends an HTTP key only after confirmation for the displayed route', async () => {
  const { check, gateway, received } = await gatewayFixture()
  const first = await check()
  expect(first?.status).toBe('manual')
  expect((await check(first?.configKey, async () => false))?.status).toBe('manual')
  expect(received).toEqual([])
  expect((await check(first?.configKey))?.status).toBe('connected')
  expect(received).toEqual(['Bearer gateway-test-only'])

  const pending = check(first?.configKey)
  gateway.baseUrl += '/other'
  expect(await pending).toBeNull()
  expect((await check(first?.configKey))?.status).toBe('manual')
  expect(received).toEqual(['Bearer gateway-test-only'])
})

it('requires fresh approval for each HTTPS check with an inherited key', async () => {
  const { check, settings, gateway } = await gatewayFixture()
  settings.agentDefaultEnv = {}
  settings.nativeChatInheritShellEnvironment = true
  vi.spyOn(loginShell, 'resolveLoginShellEnvironment').mockResolvedValue({
    ORCA_DSH_GATEWAY_API_KEY: 'shell-test-only'
  })
  vi.spyOn(shellCache, 'cachedLoginShellVariable').mockReturnValue('shell-test-only')
  const request = vi
    .spyOn(globalThis, 'fetch')
    .mockImplementation(async () => Response.json({ data: [{ id: 'test' }] }))
  gateway.baseUrl = 'https://localhost:8080/v1'
  const original = await check()
  expect(original?.status).toBe('manual')
  gateway.baseUrl = 'https://localhost:8081/v1'
  const changed = await check(original?.configKey)
  expect(changed?.status).toBe('manual')
  expect((await check(changed?.configKey, async () => false))?.status).toBe('manual')
  expect(request).not.toHaveBeenCalled()

  expect((await check(changed?.configKey))?.status).toBe('connected')
  expect((await check())?.status).toBe('manual')
  expect(request).toHaveBeenCalledTimes(1)
  expect(request).toHaveBeenCalledWith(
    'https://localhost:8081/v1/models',
    expect.objectContaining({ headers: { Authorization: 'Bearer shell-test-only' } })
  )
})

it('revokes a pending confirmation even when the same gateway is re-enabled', async () => {
  const { check, settings, gateway, received, listeners } = await gatewayFixture()
  const first = await check()
  const result = await check(first?.configKey, async () => {
    const disabled = { ...settings, dshLocalGateway: { ...gateway, enabled: false } }
    for (const listener of listeners) {
      listener(settings, disabled)
      listener(disabled, settings)
    }
    return true
  })
  expect(result).toBeNull()
  expect(received).toEqual([])
  expect(listeners.size).toBe(0)
  expect((await check(first?.configKey))?.status).toBe('connected')
  expect(received).toEqual(['Bearer gateway-test-only'])
})

it('requires fresh approval if the shell key rotates during HTTP confirmation', async () => {
  const { check, settings, received } = await gatewayFixture()
  settings.agentDefaultEnv = {}
  settings.nativeChatInheritShellEnvironment = true
  let key = 'shell-test-a'
  vi.spyOn(loginShell, 'resolveLoginShellEnvironment').mockImplementation(async () => ({
    ORCA_DSH_GATEWAY_API_KEY: key
  }))
  vi.spyOn(shellCache, 'cachedLoginShellVariable').mockImplementation(() => key)

  const first = await check()
  expect(first?.status).toBe('manual')
  const stale = await check(first?.configKey, async () => {
    key = 'shell-test-b'
    return true
  })
  expect(received).toEqual([])
  expect(stale?.status).toBe('manual')
  expect((await check(first?.configKey))?.status).toBe('connected')
  expect(received).toEqual(['Bearer shell-test-b'])
})

it('revokes shell key access during a pending check and honors an empty override', async () => {
  const { check, settings, received } = await gatewayFixture()
  vi.spyOn(loginShell, 'resolveLoginShellEnvironment').mockResolvedValue({
    ORCA_DSH_GATEWAY_API_KEY: 'shell-test-key'
  })
  settings.agentDefaultEnv = {}
  settings.nativeChatInheritShellEnvironment = false
  settings.nativeChatShellEnvironmentVariables = ['ORCA_DSH_GATEWAY_API_KEY']
  const inherited = await check()
  expect(inherited?.status).toBe('manual')
  const pendingShell = check(inherited?.configKey)
  settings.nativeChatShellEnvironmentVariables = []
  expect(await pendingShell).toBeNull()
  expect(received).toEqual([])

  vi.stubEnv('ORCA_DSH_GATEWAY_API_KEY', 'inherited-test-key')
  settings.agentDefaultEnv = { dsh: { ORCA_DSH_GATEWAY_API_KEY: '' } }
  expect((await check())?.status).toBe('connected')
  expect(received).toEqual([undefined])
})
