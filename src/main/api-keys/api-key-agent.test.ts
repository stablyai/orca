import { describe, expect, it, vi } from 'vitest'
import type { ApiKeyAuditRecord, ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import type { AgentSecretDecision } from '../agent-secrets/agent-secret-caller'
import { apiKeyEnvForBotLaunch, apiKeyEnvForRun } from './api-key-env'
import {
  callApiWithKey,
  listApiKeysForAgent,
  type ApiKeyAgentCaller,
  type ApiKeyAgentDeps
} from './api-key-agent'

const VALUES: Record<string, string> = {
  ask: 'sk-ask-value-0001',
  never: 'sk-never-value-0002',
  allow: 'sk-allow-value-0003',
  noenv: 'sk-noenv-value-0004'
}

function entry(id: string, fields: Partial<ApiKeyEntry> = {}): ApiKeyEntry {
  return {
    id,
    name: id.toUpperCase(),
    service: 'Svc',
    allowedHosts: ['api.svc.test'],
    attach: { kind: 'header', header: 'X-Api-Key' },
    envAllowed: true,
    allowedMethods: ['GET', 'HEAD', 'POST'],
    dailyLimit: 100,
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
    usage: null,
    ...fields
  }
}

const ENTRIES: ApiKeyEntry[] = [
  entry('ask'),
  entry('never', { agentAccess: { mode: 'never' } }),
  entry('allow', {
    agentAccess: { mode: 'allow', callers: [{ kind: 'bot', botId: 'bot-1' }] }
  }),
  entry('noenv', {
    envAllowed: false,
    agentAccess: { mode: 'allow', callers: [{ kind: 'bot', botId: 'bot-1' }] }
  })
]

function setup(decision: AgentSecretDecision = { allowed: true, via: 'touch-id' }) {
  const audit: ApiKeyAuditRecord[] = []
  const remembered: string[] = []
  const decide = vi.fn(async () => decision)
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('ok', { status: 200 }))
  const touched: string[] = []
  const counted: string[] = []
  const deps: ApiKeyAgentDeps = {
    store: {
      list: () => ({ ok: true, value: ENTRIES }),
      value: (id) => ({ ok: true, value: VALUES[id] }),
      touch: (id) => void touched.push(id),
      countUse: (id) => ({ ok: true, count: counted.push(id) })
    },
    audit: { append: async (record) => void audit.push(record) },
    decide,
    fetch,
    now: () => 42,
    allowLoopbackHttp: false,
    rememberSecret: (value) => void remembered.push(value)
  }
  return { deps, audit, decide, fetch, remembered, touched, counted }
}

const terminalAgent: ApiKeyAgentCaller = {
  rpc: { kind: 'local-cli' },
  agentSessionId: 'session-1',
  bot: { kind: 'owner' },
  pairedDeviceId: undefined
}
const bot = (botId: string): ApiKeyAgentCaller => ({
  ...terminalAgent,
  bot: { kind: 'bot', botId }
})
const http = (key: string) => ({
  key,
  url: 'https://api.svc.test/v1',
  method: 'GET',
  headers: []
})

describe('listApiKeysForAgent', () => {
  it('lists names, hosts and how each is attached, hides never keys, and holds no value', () => {
    const { deps } = setup()
    const result = listApiKeysForAgent(deps, terminalAgent)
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

  it('refuses a paired device', () => {
    expect(listApiKeysForAgent(setup().deps, { pairedDeviceId: 'phone' }).status).toBe('denied')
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
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'key-http',
        keyName: 'ASK',
        host: 'api.svc.test',
        method: 'GET',
        approval: 'touch-id',
        result: '200',
        caller: { kind: 'agent-session', id: 'session-1', verified: false }
      })
    ])
    expect(JSON.stringify(audit)).not.toContain(VALUES.ask)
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

describe('apiKeyEnvForRun', () => {
  it('gives env-allowed keys under their names after asking, and remembers each value for scrubbing', async () => {
    const { deps, decide, audit, remembered } = setup()
    const result = await apiKeyEnvForRun(deps, terminalAgent, {
      keys: ['ASK'],
      program: '/usr/bin/python3'
    })
    expect(result).toEqual({ status: 'ok', env: { ASK: VALUES.ask } })
    expect(decide).toHaveBeenCalledTimes(1)
    expect(remembered).toEqual([VALUES.ask])
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'key-env',
        launch: 'keys-run',
        program: 'python3',
        result: 'injected'
      })
    ])
    expect(JSON.stringify(audit)).not.toContain(VALUES.ask)
  })

  it('refuses a key that is not allowed in env, before asking', async () => {
    const { deps, decide } = setup()
    expect(
      await apiKeyEnvForRun(deps, bot('bot-1'), {
        keys: ['ASK', 'NOENV'],
        program: 'node'
      })
    ).toMatchObject({ status: 'env_not_allowed' })
    expect(decide).not.toHaveBeenCalled()
  })

  it('refuses a never key, and a listed bot needs no question for an allow key', async () => {
    const never = setup()
    expect(
      await apiKeyEnvForRun(never.deps, bot('bot-1'), {
        keys: ['NEVER'],
        program: 'node'
      })
    ).toMatchObject({
      status: 'denied'
    })
    const allow = setup()
    expect(
      await apiKeyEnvForRun(allow.deps, bot('bot-1'), {
        keys: ['ALLOW'],
        program: 'node'
      })
    ).toEqual({
      status: 'ok',
      env: { ALLOW: VALUES.allow }
    })
    expect(allow.decide).not.toHaveBeenCalled()
  })
})

describe('apiKeyEnvForBotLaunch', () => {
  it('injects only env-allowed keys that allow this bot', async () => {
    const { deps, audit, remembered, decide } = setup()
    expect(await apiKeyEnvForBotLaunch(deps, 'bot-1')).toEqual({
      ALLOW: VALUES.allow
    })
    expect(remembered).toEqual([VALUES.allow])
    expect(decide).not.toHaveBeenCalled()
    expect(audit).toEqual([
      expect.objectContaining({
        action: 'key-env',
        launch: 'bot-launch',
        keyName: 'ALLOW',
        approval: 'allow-rule',
        caller: { kind: 'bot', id: 'bot-1', verified: true }
      })
    ])
  })

  it('injects nothing for a bot that is not listed', async () => {
    const { deps, audit } = setup()
    expect(await apiKeyEnvForBotLaunch(deps, 'bot-2')).toEqual({})
    expect(audit).toEqual([])
  })
})
