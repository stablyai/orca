import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))

import type { ApiKeyAddInput } from '../../shared/api-keys/api-keys-types'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { ApiKeyAuditLog, apiKeyAuditRecord, readApiKeyAuditRecord } from './api-key-audit-log'
import { apiKeyReachChanged } from './api-key-reach'
import { ApiKeyStore } from './api-key-store'

const KEY = 'sk-store-test-Mx81Lq20Pz'
const PREFIX = 'sealed:'

function installFakeSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
    // Reversible but not plain text, so a test can tell sealed bytes from raw ones.
    encryptString: (plain) => Buffer.from(PREFIX + Buffer.from(plain).toString('hex')),
    decryptString: (cipher) => {
      const text = cipher.toString()
      if (!text.startsWith(PREFIX)) {
        throw new Error('not sealed by this store')
      }
      return Buffer.from(text.slice(PREFIX.length), 'hex').toString()
    },
    describeProtectionGap: () => null
  })
}

const input: ApiKeyAddInput = {
  name: 'WEATHER_KEY',
  service: 'OpenWeather',
  allowedHosts: ['api.openweathermap.org'],
  attach: { kind: 'query', param: 'appid' },
  envAllowed: false,
  agentAccess: { mode: 'ask' },
  allowedMethods: ['GET', 'HEAD', 'POST'],
  dailyLimit: 100,
  value: KEY,
  note: 'billing account 7'
}

describe('ApiKeyStore', () => {
  let dir: string
  let filePath: string
  let ids = 0
  const newStore = (): ApiKeyStore =>
    new ApiKeyStore(
      () => filePath,
      () => 1000,
      () => `id-${++ids}`
    )

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-api-keys-test-'))
    filePath = join(dir, 'api-keys.json')
    installFakeSecretStore()
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    removeTreeSync(dir)
  })

  it('keeps the value and the note sealed on disk, and reads them back', () => {
    const added = newStore().add(input)
    expect(added.ok).toBe(true)
    const onDisk = readFileSync(filePath, 'utf8')
    expect(onDisk).not.toContain(KEY)
    expect(onDisk).not.toContain('billing account')
    const id = added.ok ? added.entry.id : ''
    const reopened = newStore()
    expect(reopened.value(id)).toEqual({ ok: true, value: KEY })
    expect(reopened.note(id)).toEqual({ ok: true, value: 'billing account 7' })
    const listed = reopened.list()
    expect(listed.ok && listed.value[0]).toEqual({
      id,
      name: 'WEATHER_KEY',
      service: 'OpenWeather',
      allowedHosts: ['api.openweathermap.org'],
      attach: { kind: 'query', param: 'appid' },
      envAllowed: false,
      allowedMethods: ['GET', 'HEAD', 'POST'],
      dailyLimit: 100,
      createdAt: 1000,
      updatedAt: 1000,
      lastUsedAt: null,
      usage: null
    })
  })

  it('refuses a second key with the same name, and keeps the value when an edit leaves it out', () => {
    const store = newStore()
    const added = store.add(input)
    expect(store.add({ ...input, value: 'another-value-123' })).toMatchObject({
      ok: false,
      reason: 'duplicate'
    })
    const id = added.ok ? added.entry.id : ''
    const { value: _value, note: _note, ...fields } = input
    expect(store.update({ ...fields, id, service: 'OWM' }).ok).toBe(true)
    expect(store.value(id)).toEqual({ ok: true, value: KEY })
    expect(store.delete(id)).toEqual({ ok: true, value: true })
    expect(store.value(id).ok).toBe(false)
  })
})

describe('apiKeyReachChanged', () => {
  const entry = {
    id: 'k1',
    name: 'WEATHER_KEY',
    service: 'OpenWeather',
    allowedHosts: ['api.openweathermap.org'],
    attach: { kind: 'query' as const, param: 'appid' },
    envAllowed: false,
    allowedMethods: ['GET' as const, 'HEAD' as const, 'POST' as const],
    dailyLimit: 100,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    usage: null
  }
  const { value: _value, note: _note, ...fields } = input

  it('is false for a new name, service or note only', () => {
    expect(apiKeyReachChanged(entry, { ...fields, name: 'OWM_KEY', service: 'OWM' })).toBe(false)
  })

  it('is true for new hosts, attachment, env use or agent access', () => {
    expect(apiKeyReachChanged(entry, { ...fields, allowedHosts: ['evil.test'] })).toBe(true)
    expect(
      apiKeyReachChanged(entry, {
        ...fields,
        attach: { kind: 'header', header: 'X-Key' }
      })
    ).toBe(true)
    expect(apiKeyReachChanged(entry, { ...fields, envAllowed: true })).toBe(true)
    expect(
      apiKeyReachChanged(entry, {
        ...fields,
        agentAccess: { mode: 'allow', callers: [{ kind: 'bot', botId: 'b' }] }
      })
    ).toBe(true)
  })

  it('is true for an added method or a higher or no daily limit, and false for narrowing', () => {
    expect(
      apiKeyReachChanged(entry, { ...fields, allowedMethods: ['GET', 'POST', 'DELETE'] })
    ).toBe(true)
    expect(apiKeyReachChanged(entry, { ...fields, dailyLimit: 101 })).toBe(true)
    expect(apiKeyReachChanged(entry, { ...fields, dailyLimit: null })).toBe(true)
    expect(apiKeyReachChanged(entry, { ...fields, allowedMethods: ['GET'], dailyLimit: 5 })).toBe(
      false
    )
  })
})

describe('the API key audit record', () => {
  const record = {
    at: 5,
    entryId: 'k1',
    keyName: 'WEATHER_KEY',
    caller: { kind: 'local-cli' as const, id: null, verified: false },
    action: 'key-http' as const,
    approval: 'dialog' as const,
    host: 'api.openweathermap.org',
    method: 'GET',
    result: '200'
  }

  it('reads back what it wrote, keeps only known fields, and rejects other lines', () => {
    expect(readApiKeyAuditRecord(JSON.stringify(record))).toEqual(record)
    // A field the record type lacks, as a newer or tampered line could carry.
    const withValue = { ...record, value: KEY }
    const extra = apiKeyAuditRecord(withValue)
    expect(JSON.stringify(extra)).not.toContain(KEY)
    expect(readApiKeyAuditRecord(JSON.stringify({ ...record, action: 'login' }))).toBeNull()
    expect(readApiKeyAuditRecord(JSON.stringify({ ...record, launch: 'cron' }))).toBeNull()
    expect(readApiKeyAuditRecord('not json')).toBeNull()
  })

  it('writes sealed lines', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-api-key-audit-test-'))
    try {
      const path = join(dir, 'agent-key-audit.log')
      const sealer = {
        seal: (plain: string) =>
          Buffer.from(PREFIX + Buffer.from(plain).toString('hex')).toString('base64'),
        unseal: (sealed: string) => {
          const text = Buffer.from(sealed, 'base64').toString()
          return text.startsWith(PREFIX)
            ? Buffer.from(text.slice(PREFIX.length), 'hex').toString()
            : null
        }
      }
      const log = new ApiKeyAuditLog(() => path, sealer)
      await log.append(record)
      expect(readFileSync(path, 'utf8')).not.toContain('WEATHER_KEY')
      expect(await log.read({ entryId: 'k1' })).toEqual([record])
    } finally {
      removeTreeSync(dir)
    }
  })
})
