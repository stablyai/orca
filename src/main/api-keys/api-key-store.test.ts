import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))

import type { ApiKeyAddInput } from '../../shared/api-keys/api-keys-types'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import { ApiKeyAuditLog, apiKeyAuditRecord, readApiKeyAuditRecord } from './api-key-audit-log'
import { apiKeyReachChanged, sameApiKeyReach } from './api-key-reach'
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

  it('keeps the value and the note sealed on disk, and reads them back', async () => {
    const added = await newStore().add(input)
    expect(added.ok).toBe(true)
    const onDisk = readFileSync(filePath, 'utf8')
    expect(onDisk).not.toContain(KEY)
    expect(onDisk).not.toContain('billing account')
    const id = added.ok ? added.entry.id : ''
    const reopened = newStore()
    expect(await reopened.value(id)).toEqual({ ok: true, value: KEY })
    expect(await reopened.note(id)).toEqual({ ok: true, value: 'billing account 7' })
    const listed = await reopened.list()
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

  it('refuses a value too short for log scrubbing to catch, on add and on edit', async () => {
    const store = newStore()
    expect(await store.add({ ...input, value: 'k-12345' })).toMatchObject({
      ok: false,
      reason: 'invalid',
      message: 'Key is shorter than 8 characters.'
    })
    const added = await store.add({ ...input, value: 'k-123456' })
    const id = added.ok ? added.entry.id : ''
    const { value: _value, note: _note, ...fields } = input
    expect(await store.update({ ...fields, id, value: 'short' })).toMatchObject({
      ok: false,
      reason: 'invalid'
    })
    expect(await store.value(id)).toEqual({ ok: true, value: 'k-123456' })
  })

  it('refuses a second key with the same name, and keeps the value when an edit leaves it out', async () => {
    const store = newStore()
    const added = await store.add(input)
    expect(await store.add({ ...input, value: 'another-value-123' })).toMatchObject({
      ok: false,
      reason: 'duplicate'
    })
    const id = added.ok ? added.entry.id : ''
    const { value: _value, note: _note, ...fields } = input
    expect((await store.update({ ...fields, id, service: 'OWM' })).ok).toBe(true)
    expect(await store.value(id)).toEqual({ ok: true, value: KEY })
    expect(await store.valueWithEntry(id)).toMatchObject({
      ok: true,
      value: { entry: { id, service: 'OWM' }, value: KEY }
    })
    expect(await store.delete(id)).toEqual({ ok: true, value: true })
    expect((await store.value(id)).ok).toBe(false)
    expect(await store.valueWithEntry(id)).toEqual({ ok: false, reason: 'not-found' })
  })

  it('refuses a second env-allowed key that would fill a variable another one fills', async () => {
    const store = newStore()
    const first = await store.add({ ...input, envAllowed: true })
    expect(first.ok).toBe(true)
    for (const clash of [
      { name: 'OTHER_KEY', envName: 'WEATHER_KEY' },
      { name: 'OTHER_KEY', envName: 'WEATHER_KEY_BASE_URL' },
      { name: 'WEATHER_KEY_BASE_URL' }
    ]) {
      expect(await store.add({ ...input, ...clash, envAllowed: true })).toMatchObject({
        ok: false,
        reason: 'duplicate',
        message: expect.stringMatching(/WEATHER_KEY.* goes in the env variable WEATHER_KEY/)
      })
    }
    // A key kept out of env fills no variable, and an edit doesn't clash with the key's own copy.
    const second = await store.add({ ...input, name: 'OTHER_KEY', envName: 'WEATHER_KEY' })
    expect(second.ok).toBe(true)
    const { value: _value, note: _note, ...fields } = input
    const id = second.ok ? second.entry.id : ''
    expect(
      await store.update({
        ...fields,
        id,
        name: 'OTHER_KEY',
        envName: 'WEATHER_KEY',
        envAllowed: true
      })
    ).toMatchObject({ ok: false, reason: 'duplicate' })
    const firstId = first.ok ? first.entry.id : ''
    const edited = await store.update({ ...fields, id: firstId, envAllowed: true, note: 'n' })
    expect(edited.ok).toBe(true)
  })

  it('refuses a save checked against a copy whose reach changed since, and keeps the newer one', async () => {
    const store = newStore()
    const added = await store.add(input)
    const before = added.ok ? added.entry : null
    if (!before) {
      throw new Error('add failed')
    }
    const { value: _value, note: _note, ...fields } = input
    const revoked = { mode: 'never' as const }
    expect((await newStore().update({ ...fields, id: before.id, agentAccess: revoked })).ok).toBe(
      true
    )
    expect(
      await store.update({ ...fields, id: before.id, note: 'stale form' }, before)
    ).toMatchObject({
      ok: false,
      reason: 'invalid',
      message: expect.stringMatching(/another window/)
    })
    const listed = await store.list()
    expect(listed.ok && listed.value[0].agentAccess).toEqual(revoked)
    expect(await store.note(before.id)).toEqual({ ok: true, value: 'billing account 7' })
    const now = listed.ok ? listed.value[0] : before
    await store.countUse(before.id, 'within-limit')
    expect(
      (await store.update({ ...fields, id: before.id, agentAccess: revoked, note: 'n' }, now)).ok
    ).toBe(true)
  })

  it('counts uses in flight together one at a time, so none goes past the limit', async () => {
    const added = await newStore().add({ ...input, dailyLimit: 5 })
    const id = added.ok ? added.entry.id : ''
    // Two stores on one file, as two windows or two requests would have.
    const [first, second] = [newStore(), newStore()]
    const counts = await Promise.all(
      Array.from({ length: 8 }, (_, at) => (at % 2 ? first : second).countUse(id, 'within-limit'))
    )
    expect(counts.filter((count) => count.ok).map((count) => count.ok && count.count)).toEqual([
      1, 2, 3, 4, 5
    ])
    expect(counts.filter((count) => !count.ok)).toEqual(
      Array.from({ length: 3 }, () => ({ ok: false, reason: 'over-limit', count: 5, limit: 5 }))
    )
    const listed = await newStore().list()
    expect(listed.ok && listed.value[0].usage).toMatchObject({ count: 5 })
  })

  it('counts a use against the limit stored when it is counted, not one read before', async () => {
    const added = await newStore().add({ ...input, dailyLimit: 3 })
    const before = added.ok ? added.entry : null
    const store = newStore()
    expect(await store.countUse(before?.id ?? '', 'within-limit')).toEqual({ ok: true, count: 1 })
    // Settings lowers the limit while a request that read the key at 3 waits for its approval.
    const { value: _value, note: _note, ...fields } = input
    expect((await newStore().update({ ...fields, id: before?.id ?? '', dailyLimit: 1 })).ok).toBe(
      true
    )
    expect(await store.countUse(before?.id ?? '', 'within-limit')).toEqual({
      ok: false,
      reason: 'over-limit',
      count: 1,
      limit: 1
    })
    expect(await store.countUse(before?.id ?? '', 'no-limit')).toEqual({ ok: true, count: 2 })
  })

  it('fails closed on a file it cannot read, and never writes over it', async () => {
    await newStore().add(input)
    const broken = readFileSync(filePath, 'utf8').replace('"index":"', '"index":"x')
    writeFileSync(filePath, broken)
    const store = newStore()
    expect(await store.list()).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(await store.countUse('id-1', 'no-limit')).toMatchObject({
      ok: false,
      reason: 'unavailable'
    })
    expect(await store.add({ ...input, name: 'OTHER_KEY' })).toMatchObject({
      ok: false,
      reason: 'unavailable'
    })
    expect(await store.delete('id-1')).toMatchObject({ ok: false, reason: 'unavailable' })
    expect(readFileSync(filePath, 'utf8')).toBe(broken)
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

  it('is true for a new name that moves an env-allowed key to another variable', () => {
    const inEnv = { ...entry, envAllowed: true }
    expect(apiKeyReachChanged(inEnv, { ...fields, envAllowed: true, name: 'OWM_KEY' })).toBe(true)
    expect(
      apiKeyReachChanged(
        { ...inEnv, envName: 'OWM' },
        { ...fields, envAllowed: true, envName: 'OWM', name: 'OWM_KEY' }
      )
    ).toBe(false)
    expect(
      apiKeyReachChanged(inEnv, {
        ...fields,
        envAllowed: true,
        name: 'OWM_KEY',
        envName: entry.name
      })
    ).toBe(false)
    expect(sameApiKeyReach(inEnv, { ...inEnv, name: 'OWM_KEY' })).toBe(false)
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

  it('keeps a use id, and reads a use as its result, or as started when none followed', async () => {
    const started = { ...record, useId: 'use-1', result: 'started' }
    const sent = { ...record, at: 6, useId: 'use-1' }
    expect(readApiKeyAuditRecord(JSON.stringify(sent))).toEqual(sent)
    expect(apiKeyAuditRecord(sent)).toEqual(sent)
    expect(readApiKeyAuditRecord(JSON.stringify({ ...sent, useId: '' }))).toBeNull()
    expect(readApiKeyAuditRecord(JSON.stringify({ ...sent, useId: 'x'.repeat(65) }))).toBeNull()

    const dir = mkdtempSync(join(tmpdir(), 'orca-api-key-audit-test-'))
    try {
      const log = new ApiKeyAuditLog(() => join(dir, 'agent-key-audit.log'), {
        seal: (plain) => Buffer.from(plain).toString('base64'),
        unseal: (sealed) => Buffer.from(sealed, 'base64').toString()
      })
      const unfinished = { ...started, entryId: 'k2', useId: 'use-2' }
      for (const line of [started, sent, unfinished]) {
        await expect(log.append(line)).resolves.toBe(true)
      }
      expect(await log.read()).toEqual([unfinished, sent])
    } finally {
      removeTreeSync(dir)
    }
  })
})
