import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import type { GoogleApi } from '../../../google/google-api-client'
import { PluginGoogleAccounts } from './plugin-host-google-account'
import { createPluginGoogleHostService } from './plugin-host-google-service'
import { UNSCOPED_PLUGIN_HOST_CALL } from './plugin-host-call-scope'
import { pluginCapabilitySchema } from '#shared/plugins/capabilities/plugin-capabilities'
import type { PluginHostMethodContext } from './plugin-host-method-bind'

const dirs: string[] = []
afterEach(() => {
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function api(http: GoogleApi['get'], writes?: () => void): GoogleApi {
  return {
    email: 'owner@example.test',
    get: http,
    find: async () => null,
    send: async () => {
      writes?.()
      throw new Error('unexpected Google write')
    },
    bytes: async () => new Uint8Array()
  }
}

function accountFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'orca-plugin-google-'))
  dirs.push(dir)
  const accounts = new PluginGoogleAccounts({
    keyPath: join(dir, 'refs.key'),
    listAccounts: async () => [
      {
        email: 'owner@example.test',
        status: 'connected',
        services: [{ service: 'calendar', state: 'ready' }]
      }
    ],
    defaultAccount: async () => 'owner@example.test',
    api: async () =>
      api(async (_service, _url, read) => {
        const value = read({ items: [{ id: 'primary', summary: 'Primary', primary: true }] })
        if (value === null) {
          throw new Error('unreadable')
        }
        return value
      })
  })
  return accounts
}

function context(grant: unknown): PluginHostMethodContext {
  return {
    pluginId: 'acme.google',
    surface: 'worker',
    scope: UNSCOPED_PLUGIN_HOST_CALL,
    services: {
      resolveActiveWorktreeContext: async () => null,
      listWorktreeTerminals: async () => [],
      listAgentStatuses: () => [],
      sendTerminalText: async () => ({ accepted: false }),
      dispatchPluginNotification: async () => ({ delivered: false }),
      storage: {
        get: () => undefined,
        set: () => ({ ok: true }),
        delete: () => {},
        keys: () => []
      },
      secrets: {
        get: () => ({ ok: true, value: null }),
        set: () => ({ ok: true }),
        delete: () => {},
        protection: () => 'os-keyring'
      },
      settings: { getAll: () => ({}), set: () => ({ ok: true }) },
      grantedCapabilities: [pluginCapabilitySchema.parse(grant)]
    }
  }
}

it('publishes opaque, stable account references and reads them by reference', async () => {
  const accounts = accountFixture()
  const service = createPluginGoogleHostService({ accounts, now: () => 1 })
  const grant = pluginCapabilitySchema.parse({ kind: 'google:accounts' })
  const listed = await service.accounts(context(grant), grant, {})

  if (typeof listed !== 'object' || listed === null || !('accounts' in listed)) {
    throw new Error('account list missing')
  }
  const account = Array.isArray(listed.accounts) ? listed.accounts[0] : undefined
  if (typeof account !== 'object' || account === null) {
    throw new Error('account missing')
  }
  if (typeof account.email !== 'string' || typeof account.id !== 'string') {
    throw new Error('account projection missing')
  }
  expect(account.email).toBe('owner@example.test')
  expect(account.id).toMatch(/^google:[A-Za-z0-9_-]{43}$/)
  expect(account.id).not.toContain('owner@example.test')
  expect((await accounts.list())[0]?.id).toBe(account.id)
  await expect(accounts.resolve(grant, 'owner@example.test')).rejects.toMatchObject({
    code: 'not_permitted'
  })
})

it('does not call Google for a rejected calendar mutation', async () => {
  let writes = 0
  const accounts = new PluginGoogleAccounts({
    key: 'test-reference-key-012345678901234567890',
    listAccounts: async () => [
      {
        email: 'owner@example.test',
        status: 'connected',
        services: [{ service: 'calendar', state: 'ready' }]
      }
    ],
    defaultAccount: async () => 'owner@example.test',
    api: async () =>
      api(
        async (_service, url, read) => {
          const value = read(
            url.includes('/calendarList/')
              ? { id: 'primary', summary: 'Primary', primary: true }
              : url.includes('/calendarList')
                ? { items: [{ id: 'primary', summary: 'Primary', primary: true }] }
                : url.includes('/events/')
                  ? {
                      id: 'event-1',
                      etag: 'v1',
                      summary: 'Review',
                      start: { dateTime: '2026-12-30T10:00:00Z' },
                      end: { dateTime: '2026-12-30T11:00:00Z' }
                    }
                  : { items: [] }
          )
          if (value === null) {
            throw new Error('unreadable')
          }
          return value
        },
        () => {
          writes += 1
        }
      )
  })
  let confirmations = 0
  const service = createPluginGoogleHostService({ accounts, now: () => 1 })
  service.confirm = async () => {
    confirmations += 1
    return 'cancelled'
  }
  const grant = pluginCapabilitySchema.parse({ kind: 'google:calendar:write' })
  const account = (await accounts.list())[0]!

  const result = await service.calendarUpdateEvent(context(grant), grant, {
    accountId: account.id,
    calendarId: 'primary',
    eventId: 'event-1',
    summary: 'Changed'
  })

  expect(result).toEqual({ ok: false, reason: 'not_confirmed' })
  expect(confirmations).toBe(1)
  expect(writes).toBe(0)
})
