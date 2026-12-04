import { describe, expect, it } from 'vitest'
import type { ApiKeyAuditRecord } from '../../shared/api-keys/api-keys-types'
import { API_KEY_NOT_RECORDED_DETAIL, callApiWithKey, listApiKeysForAgent } from './api-key-agent'
import { bot, ENTRIES, entry, setup, terminalAgent, VALUES } from './api-key-agent.test-fixtures'
import { readApiKeyAuditRecord } from './api-key-audit-log'

const http = (key: string) => ({
  key,
  url: 'https://api.svc.test/v1',
  method: 'GET',
  headers: []
})

const results = (audit: ApiKeyAuditRecord[]) => audit.map((line) => line.result)

describe('listApiKeysForAgent', () => {
  it('lists names, hosts and how each is attached, hides never keys, and holds no value', async () => {
    const { deps } = setup()
    const result = await listApiKeysForAgent(deps, terminalAgent)
    expect(result.status === 'ok' && result.keys.map((key) => key.name)).toEqual([
      'ASK',
      'ALLOW',
      'NOENV'
    ])
    expect(result.status === 'ok' && result.keys[0]).toEqual({
      name: 'ASK',
      service: 'Svc',
      allowedHosts: ['api.svc.test'],
      attach: { kind: 'header', header: 'X-Api-Key' },
      envAllowed: true,
      envName: 'ASK',
      allowedMethods: ['GET', 'HEAD', 'POST'],
      dailyLimit: 100,
      usedToday: 0
    })
    const text = JSON.stringify(result)
    for (const value of Object.values(VALUES)) {
      expect(text).not.toContain(value)
    }
  })

  it('refuses a paired device', async () => {
    expect((await listApiKeysForAgent(setup().deps, { pairedDeviceId: 'phone' })).status).toBe(
      'denied'
    )
  })
})

describe('callApiWithKey access', () => {
  it('asks a person for a terminal agent on an ask key, then sends and records host and method only', async () => {
    const { deps, decide, fetch, audit, counted } = setup()
    const result = await callApiWithKey(deps, terminalAgent, http('ASK'))
    expect(result).toMatchObject({ status: 'ok', response: { status: 200 } })
    expect(decide).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(counted).toEqual(['ask'])
    const line = {
      action: 'key-http',
      keyName: 'ASK',
      host: 'api.svc.test',
      method: 'GET',
      approval: 'touch-id',
      caller: { kind: 'agent-session', id: 'session-1', verified: false }
    }
    expect(audit).toEqual([
      expect.objectContaining({ ...line, result: 'started' }),
      expect.objectContaining({ ...line, result: '200' })
    ])
    expect(JSON.stringify(audit)).not.toContain(VALUES.ask)
  })

  it('reads the key only once its started line is on disk, and ends that use with the same id', async () => {
    const { deps, audit } = setup()
    const valueWithEntry = deps.store.valueWithEntry
    let recordedAtRead: string[] = []
    deps.store.valueWithEntry = async (id) => {
      recordedAtRead = results(audit)
      return valueWithEntry(id)
    }
    await callApiWithKey(deps, terminalAgent, http('ASK'))
    expect(recordedAtRead).toEqual(['started'])
    expect(audit[0]?.useId).toEqual(expect.any(String))
    expect(audit[1]?.useId).toBe(audit[0]?.useId)
  })

  it('sends nothing, and says failed, when the started line cannot be written', async () => {
    const { deps, breakAudit, fetch, remembered } = setup()
    breakAudit()
    let read = false
    deps.store.valueWithEntry = async () => {
      read = true
      return { ok: false, reason: 'not-found' }
    }
    const result = await callApiWithKey(deps, terminalAgent, http('ASK'))
    expect(result).toEqual({ status: 'failed', detail: API_KEY_NOT_RECORDED_DETAIL })
    expect(read).toBe(false)
    expect(fetch).not.toHaveBeenCalled()
    expect(remembered).toEqual([])
  })

  it('sends nothing when the person declines', async () => {
    const { deps, fetch, audit } = setup({
      allowed: false,
      reason: 'declined'
    })
    expect(await callApiWithKey(deps, terminalAgent, http('ASK'))).toMatchObject({
      status: 'denied'
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(audit[0]).toMatchObject({ approval: 'denied', result: 'denied' })
  })

  it('refuses a never key without asking', async () => {
    const { deps, decide, fetch } = setup()
    expect(await callApiWithKey(deps, bot('bot-1'), http('NEVER'))).toMatchObject({
      status: 'denied'
    })
    expect(decide).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
  })

  it('lets a listed bot through an allow key without asking', async () => {
    const { deps, decide, audit } = setup()
    expect(await callApiWithKey(deps, bot('bot-1'), http('ALLOW'))).toMatchObject({ status: 'ok' })
    expect(decide).not.toHaveBeenCalled()
    expect(audit[0]).toMatchObject({
      approval: 'allow-rule',
      caller: { kind: 'bot', id: 'bot-1', verified: true }
    })
  })

  it('asks for an allow key when the caller is another bot, an ended bot run, or not a bot', async () => {
    for (const caller of [
      bot('bot-2'),
      { ...terminalAgent, bot: { kind: 'ended' } as const },
      terminalAgent
    ]) {
      const { deps, decide } = setup()
      await callApiWithKey(deps, caller, http('ALLOW'))
      expect(decide).toHaveBeenCalledTimes(1)
    }
  })

  it('checks the target before asking anyone', async () => {
    const { deps, decide, audit } = setup()
    const result = await callApiWithKey(deps, terminalAgent, {
      ...http('ASK'),
      url: 'https://evil.test/'
    })
    expect(result).toMatchObject({ status: 'host_not_allowed' })
    expect(decide).not.toHaveBeenCalled()
    expect(audit[0]).toMatchObject({
      approval: 'none',
      result: 'host_not_allowed',
      host: 'evil.test'
    })
  })

  it('sends nothing when the key is edited to other hosts or another slot while the person decides', async () => {
    for (const edited of [
      { allowedHosts: ['api.other.test'] },
      { attach: { kind: 'query', param: 'key' } as const }
    ]) {
      let current = ENTRIES
      const { deps, decide, fetch, audit } = setup(undefined, () => current)
      decide.mockImplementationOnce(async () => {
        current = ENTRIES.map((one) => (one.id === 'ask' ? entry('ask', edited) : one))
        return { allowed: true, via: 'touch-id' }
      })
      expect(await callApiWithKey(deps, terminalAgent, http('ASK'))).toMatchObject({
        status: 'denied',
        detail: expect.stringMatching(/changed ASK/)
      })
      expect(fetch).not.toHaveBeenCalled()
      expect(results(audit)).toEqual(['started', 'denied'])
      expect(audit[1]).toMatchObject({ approval: 'touch-id', result: 'denied' })
    }
  })

  it('sends the new value when only the value or the note changed while the person decides', async () => {
    let current = ENTRIES
    let value = VALUES.ask
    const rotated = 'sk-ask-rotated-0005'
    const { deps, decide, fetch } = setup(undefined, () => current)
    const read = deps.store.valueWithEntry
    deps.store.valueWithEntry = async (id) => {
      const found = await read(id)
      return found.ok ? { ok: true, value: { ...found.value, value } } : found
    }
    decide.mockImplementationOnce(async () => {
      current = ENTRIES.map((one) => (one.id === 'ask' ? { ...one, updatedAt: 2 } : one))
      value = rotated
      return { allowed: true, via: 'touch-id' }
    })
    expect(await callApiWithKey(deps, terminalAgent, http('ASK'))).toMatchObject({ status: 'ok' })
    expect(fetch).toHaveBeenCalledTimes(1)
    expect(new Headers(fetch.mock.calls[0][1]?.headers).get('X-Api-Key')).toBe(rotated)
  })

  it('sends nothing when the key turns to never while the person decides', async () => {
    let current = ENTRIES
    const { deps, decide, fetch, audit } = setup(undefined, () => current)
    decide.mockImplementationOnce(async () => {
      current = ENTRIES.map((one) =>
        one.id === 'ask' ? { ...one, agentAccess: { mode: 'never' as const } } : one
      )
      return { allowed: true, via: 'touch-id' }
    })
    expect(await callApiWithKey(deps, terminalAgent, http('ASK'))).toMatchObject({
      status: 'denied',
      detail: expect.stringMatching(/changed who may use ASK.*Nothing was sent/)
    })
    expect(fetch).not.toHaveBeenCalled()
    expect(results(audit)).toEqual(['started', 'denied'])
    expect(audit[1]).toMatchObject({ approval: 'touch-id', result: 'denied' })
  })

  it('sends nothing on an allow rule that stops listing the bot before the key is read', async () => {
    let current = ENTRIES
    const { deps, decide, fetch, audit } = setup(undefined, () => current)
    const countUse = deps.store.countUse
    deps.store.countUse = async (id, limit) => {
      // A Settings save queued ahead of the key read.
      current = ENTRIES.map((one) =>
        one.id === 'allow' ? { ...one, agentAccess: { mode: 'ask' as const } } : one
      )
      return countUse(id, limit)
    }
    expect(await callApiWithKey(deps, bot('bot-1'), http('ALLOW'))).toMatchObject({
      status: 'denied'
    })
    expect(decide).not.toHaveBeenCalled()
    expect(fetch).not.toHaveBeenCalled()
    expect(results(audit)).toEqual(['started', 'denied'])
    expect(audit[1]).toMatchObject({ approval: 'allow-rule', result: 'denied' })
  })

  it('says Orca could not ask, naming no method, when the question could not be put', async () => {
    const { deps, fetch, audit } = setup({ allowed: false, reason: 'unavailable' })
    expect(await callApiWithKey(deps, terminalAgent, http('ASK'))).toEqual({
      status: 'denied',
      detail: 'Orca could not ask the user right now. Nothing was sent.'
    })
    expect(fetch).not.toHaveBeenCalled()
    // Nobody refused: the record says no one was asked, not that the person declined.
    expect(audit[0]).toMatchObject({ approval: 'none', result: 'denied' })
  })

  it('records a method name too long to send so the record still reads back', async () => {
    const { deps, audit } = setup()
    const method = 'X'.repeat(300)
    await callApiWithKey(deps, terminalAgent, { ...http('ASK'), method })
    expect(audit).toHaveLength(1)
    expect(readApiKeyAuditRecord(JSON.stringify(audit[0]))).toMatchObject({
      method: method.slice(0, 256)
    })
  })

  it('sends nothing when a use the person allowed cannot be counted', async () => {
    const { deps, decide, fetch, audit } = setup()
    deps.store.countUse = async () => ({ ok: false, reason: 'unavailable', message: 'disk full' })
    expect(await callApiWithKey(deps, terminalAgent, http('ASK'))).toMatchObject({
      status: 'failed',
      detail: expect.stringMatching(/could not count/)
    })
    expect(decide).toHaveBeenCalledTimes(1)
    expect(fetch).not.toHaveBeenCalled()
    expect(audit[0]).toMatchObject({ approval: 'touch-id', result: 'failed' })
  })

  it('says no_key for an unknown name, and refuses a paired device', async () => {
    const { deps } = setup()
    expect(await callApiWithKey(deps, terminalAgent, http('MISSING'))).toMatchObject({
      status: 'no_key'
    })
    expect(
      await callApiWithKey(deps, { ...terminalAgent, pairedDeviceId: 'phone' }, http('ASK'))
    ).toMatchObject({ status: 'denied' })
  })
})
