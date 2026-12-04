// The methods a key allows and its daily limit, through the real store on a temp file: a method off
// the list is refused before anyone is asked, an `allow` rule asks again past the limit, the count
// survives a reload and starts over on a new local day, and files saved before these fields read with
// the safe defaults.
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { request } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('electron', () => ({ app: { getPath: () => '/nonexistent' } }))

import type {
  ApiKeyAddInput,
  ApiKeyAgentAccess,
  ApiKeyAuditRecord
} from '../../shared/api-keys/api-keys-types'
import { removeTreeSync } from '../../shared/file-write/windows-transient-lock-removal'
import { _resetSecretStoreForTests, setSecretStore } from '../../shared/secure-storage/secret-store'
import type { AgentSecretDecision, AgentSecretPrompt } from '../agent-secrets/agent-secret-caller'
import {
  callApiWithKey,
  listApiKeysForAgent,
  type ApiKeyAgentCaller,
  type ApiKeyAgentDeps
} from './api-key-agent'
import { apiKeyEnvForBotLaunch, apiKeyEnvForRun } from './api-key-env'
import { API_KEY_GATEWAY_STATUS_HEADER, ApiKeyGateway } from './api-key-gateway'
import { ApiKeyStore } from './api-key-store'

const VALUE = 'sk-limits-test-Qp83Zx-0917'
const PREFIX = 'sealed:'
const seal = (plain: string): string =>
  Buffer.from(PREFIX + Buffer.from(plain).toString('hex')).toString('base64')

function installFakeSecretStore(): void {
  setSecretStore({
    isEncryptionAvailable: () => true,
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

const ALLOW_BOT_1: ApiKeyAgentAccess = {
  mode: 'allow',
  callers: [{ kind: 'bot', botId: 'bot-1' }]
}
const bot1: ApiKeyAgentCaller = {
  rpc: { kind: 'local-cli' },
  agentSessionId: 'session-1',
  bot: { kind: 'bot', botId: 'bot-1', name: 'Scout' },
  pairedDeviceId: undefined
}
const terminalAgent: ApiKeyAgentCaller = { ...bot1, bot: { kind: 'owner' } }

const base: ApiKeyAddInput = {
  name: 'KALODATA_KEY',
  service: 'Kalodata',
  allowedHosts: ['api.kalodata.test'],
  attach: { kind: 'header', header: 'X-Api-Key' },
  envAllowed: true,
  agentAccess: ALLOW_BOT_1,
  allowedMethods: ['GET', 'HEAD', 'POST'],
  dailyLimit: 2,
  value: VALUE
}
const get = (url = 'https://api.kalodata.test/v1/credits') => ({
  key: 'KALODATA_KEY',
  url,
  method: 'GET',
  headers: []
})

/** A GET through the gateway, as a program sends it: the answer's status and Orca's refusal, if any. */
function viaGateway(url: string): Promise<[number, string | string[] | undefined]> {
  return new Promise((resolve, reject) => {
    request(url, (res) => {
      res.resume()
      res.on('end', () =>
        resolve([res.statusCode ?? 0, res.headers[API_KEY_GATEWAY_STATUS_HEADER]])
      )
    })
      .on('error', reject)
      .end()
  })
}

describe('API key use limits', () => {
  let dir: string
  let filePath: string
  let now: number
  let ids: number

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-api-key-limits-test-'))
    filePath = join(dir, 'api-keys.json')
    now = new Date(2026, 11, 3, 9, 30).getTime()
    ids = 0
    installFakeSecretStore()
  })

  afterEach(() => {
    _resetSecretStoreForTests()
    removeTreeSync(dir)
  })

  const openStore = (): ApiKeyStore =>
    new ApiKeyStore(
      () => filePath,
      () => now,
      () => `id-${++ids}`
    )

  async function setup(input: Partial<ApiKeyAddInput> = {}) {
    const store = openStore()
    const added = await store.add({ ...base, ...input })
    if (!added.ok) {
      throw new Error(`add failed: ${JSON.stringify(added)}`)
    }
    const audit: ApiKeyAuditRecord[] = []
    const answers: AgentSecretDecision[] = []
    const decide = vi.fn(
      async (_prompt: AgentSecretPrompt): Promise<AgentSecretDecision> =>
        answers.shift() ?? { allowed: true, via: 'touch-id' }
    )
    const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('ok', { status: 200 }))
    const deps: ApiKeyAgentDeps = {
      store,
      audit: {
        append: async (record) => {
          audit.push(record)
          return true
        }
      },
      decide,
      fetch,
      now: () => now,
      allowLoopbackHttp: false,
      rememberSecret: () => undefined
    }
    const usage = async () => {
      const list = await openStore().list()
      return list.ok ? list.value[0].usage : 'unreadable'
    }
    return { deps, decide, fetch, audit, answers, usage }
  }

  describe('allowed methods', () => {
    it('refuses a method the key does not allow before anyone is asked, and counts nothing', async () => {
      const { deps, decide, fetch, audit, usage } = await setup({ agentAccess: { mode: 'ask' } })
      const result = await callApiWithKey(deps, terminalAgent, { ...get(), method: 'DELETE' })
      expect(result).toMatchObject({ status: 'method_not_allowed' })
      expect(result.status !== 'ok' && result.detail).toContain('GET, HEAD, POST')
      expect(decide).not.toHaveBeenCalled()
      expect(fetch).not.toHaveBeenCalled()
      expect(audit).toEqual([
        expect.objectContaining({
          approval: 'none',
          method: 'DELETE',
          result: 'method_not_allowed'
        })
      ])
      expect(await usage()).toBeNull()
    })

    it('sends a method once the key allows it', async () => {
      const { deps, fetch } = await setup({ allowedMethods: ['GET', 'DELETE'] })
      expect(await callApiWithKey(deps, bot1, { ...get(), method: 'DELETE' })).toMatchObject({
        status: 'ok'
      })
      expect(fetch).toHaveBeenCalledTimes(1)
    })
  })

  describe('the approval dialog', () => {
    it('shows the path with query values left out, and records host and method only', async () => {
      const { deps, decide, audit } = await setup({ agentAccess: { mode: 'ask' } })
      await callApiWithKey(
        deps,
        terminalAgent,
        get('https://api.kalodata.test/v1/items?limit=50&cursor=abc123#top')
      )
      const prompt = decide.mock.calls[0][0]
      expect(prompt.dialog.detail).toContain(
        'Request: GET https://api.kalodata.test/v1/items?limit=&cursor='
      )
      expect(prompt.touchIdReason).toContain('/v1/items?limit=&cursor=')
      expect(`${prompt.dialog.detail}${prompt.touchIdReason}`).not.toMatch(/50|abc123|top/)
      expect(JSON.stringify(audit)).not.toContain('/v1/items')
      expect(audit[0]).toMatchObject({ host: 'api.kalodata.test', method: 'GET' })
    })
  })

  describe('daily limit', () => {
    it('lets the listed bot through up to the limit, then asks before each further use that day', async () => {
      const { deps, decide, fetch, audit, usage } = await setup()
      for (let i = 0; i < 2; i++) {
        expect(await callApiWithKey(deps, bot1, get())).toMatchObject({ status: 'ok' })
      }
      expect(decide).not.toHaveBeenCalled()
      expect(await callApiWithKey(deps, bot1, get())).toMatchObject({ status: 'ok' })
      expect(await callApiWithKey(deps, bot1, get())).toMatchObject({ status: 'ok' })
      expect(decide).toHaveBeenCalledTimes(2)
      const prompt = decide.mock.calls[0][0]
      expect(prompt.dialog.detail).toContain(
        'KALODATA_KEY was used 2 times today; its daily limit without asking is 2.'
      )
      expect(prompt.touchIdReason).toContain("past the key's daily limit")
      expect(fetch).toHaveBeenCalledTimes(4)
      // Each use's result line; its started line before it carries the same approval.
      const ended = audit.filter((record) => record.result !== 'started')
      expect(ended.map((record) => record.approval)).toEqual([
        'allow-rule',
        'allow-rule',
        'touch-id',
        'touch-id'
      ])
      expect(audit).toHaveLength(8)
      // The uses the person allowed count too.
      expect(await usage()).toEqual({ day: '2026-12-03', count: 4 })
    })

    it('refuses past the limit with the reason when the person declines or cannot be asked', async () => {
      const { deps, fetch, answers } = await setup({ dailyLimit: 1 })
      await callApiWithKey(deps, bot1, get())
      answers.push(
        { allowed: false, reason: 'declined' },
        { allowed: false, reason: 'unavailable' }
      )
      const declined = await callApiWithKey(deps, bot1, get())
      expect(declined).toMatchObject({ status: 'denied' })
      expect(declined.status !== 'ok' && declined.detail).toContain('The user declined.')
      expect(declined.status !== 'ok' && declined.detail).toContain('daily limit')
      const unasked = await callApiWithKey(deps, bot1, get())
      expect(unasked).toMatchObject({ status: 'denied' })
      expect(unasked.status !== 'ok' && unasked.detail).toMatch(
        /daily limit without asking is 1\..*could not ask the user.*Settings > API keys/
      )
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('starts over on a new local day', async () => {
      const { deps, decide, usage } = await setup({ dailyLimit: 1 })
      await callApiWithKey(deps, bot1, get())
      expect(await usage()).toEqual({ day: '2026-12-03', count: 1 })
      now = new Date(2026, 11, 4, 0, 1).getTime()
      expect(await callApiWithKey(deps, bot1, get())).toMatchObject({ status: 'ok' })
      expect(decide).not.toHaveBeenCalled()
      expect(await usage()).toEqual({ day: '2026-12-04', count: 1 })
    })

    it('never refuses and ask asks, whatever the count', async () => {
      const never = await setup({ agentAccess: { mode: 'never' }, dailyLimit: null })
      expect(await callApiWithKey(never.deps, bot1, get())).toMatchObject({ status: 'denied' })
      expect(never.decide).not.toHaveBeenCalled()
      expect(await never.usage()).toBeNull()
      removeTreeSync(dir)
      dir = mkdtempSync(join(tmpdir(), 'orca-api-key-limits-test-'))
      filePath = join(dir, 'api-keys.json')
      const ask = await setup({ agentAccess: { mode: 'ask' } })
      await callApiWithKey(ask.deps, bot1, get())
      expect(ask.decide).toHaveBeenCalledTimes(1)
      // A use a person approved still counts toward the day.
      expect(await ask.usage()).toEqual({ day: '2026-12-03', count: 1 })
    })

    it('has no limit when set to null', async () => {
      const { deps, decide, usage } = await setup({ dailyLimit: null })
      for (let i = 0; i < 5; i++) {
        await callApiWithKey(deps, bot1, get())
      }
      expect(decide).not.toHaveBeenCalled()
      expect(await usage()).toEqual({ day: '2026-12-03', count: 5 })
    })

    it("counts a program's requests one by one, not its grant, and refuses past the limit unasked", async () => {
      const { deps, decide, fetch, usage } = await setup({ dailyLimit: 2 })
      const gateway = new ApiKeyGateway(async () => deps)
      try {
        const run = await apiKeyEnvForRun(deps, gateway, bot1, {
          keys: ['KALODATA_KEY'],
          command: ['node']
        })
        const bot = await apiKeyEnvForBotLaunch(deps, gateway, { botId: 'bot-1', sessionId: 's1' })
        expect(await usage()).toBeNull()
        const base = run.status === 'ok' ? run.env.KALODATA_KEY_BASE_URL : ''
        expect(await viaGateway(`${base}/v1/credits`)).toEqual([200, undefined])
        expect(await viaGateway(`${bot.KALODATA_KEY_BASE_URL}/v1/credits`)).toEqual([
          200,
          undefined
        ])
        expect(await usage()).toEqual({ day: '2026-12-03', count: 2 })
        expect(await viaGateway(`${base}/v1/credits`)).toEqual([429, 'daily_limit_reached'])
        expect(await viaGateway(`${bot.KALODATA_KEY_BASE_URL}/v1`)).toEqual([
          429,
          'daily_limit_reached'
        ])
        expect(decide).not.toHaveBeenCalled()
        expect(fetch).toHaveBeenCalledTimes(2)
        // `orca http --key` still asks the person past the limit.
        expect(await callApiWithKey(deps, bot1, get())).toMatchObject({ status: 'ok' })
        expect(decide).toHaveBeenCalledTimes(1)
        expect(await usage()).toEqual({ day: '2026-12-03', count: 3 })
      } finally {
        gateway.close()
      }
    })

    it("keeps today's count across a reload, and shows it to agents", async () => {
      const { deps } = await setup({ dailyLimit: 5 })
      await callApiWithKey(deps, bot1, get())
      await callApiWithKey(deps, bot1, get())
      const reopened = openStore()
      const listed = await listApiKeysForAgent({ store: reopened, now: () => now }, bot1)
      expect(listed.status === 'ok' && listed.keys[0]).toMatchObject({
        allowedMethods: ['GET', 'HEAD', 'POST'],
        dailyLimit: 5,
        usedToday: 2
      })
      expect(readFileSync(filePath, 'utf8')).not.toContain('usage')
    })
  })

  describe('files saved before methods and limits', () => {
    it('read with GET, HEAD and POST, a limit of 100 and no uses, and save the fields on edit', async () => {
      const entry = {
        id: 'old-1',
        name: 'OLD_KEY',
        service: 'Old',
        allowedHosts: ['api.old.test'],
        attach: { kind: 'header', header: 'X-Api-Key' },
        envAllowed: false,
        agentAccess: ALLOW_BOT_1,
        createdAt: 1,
        updatedAt: 1,
        lastUsedAt: 5
      }
      writeFileSync(
        filePath,
        JSON.stringify({
          version: 1,
          format: 'orca-api-keys-v1',
          index: seal(JSON.stringify({ entries: [entry] })),
          values: { 'old-1': seal(JSON.stringify(['api-key', 'old-1', VALUE])) },
          notes: {}
        })
      )
      const store = openStore()
      const list = await store.list()
      expect(list.ok && list.value[0]).toMatchObject({
        allowedMethods: ['GET', 'HEAD', 'POST'],
        dailyLimit: 100,
        usage: null,
        lastUsedAt: 5
      })
      const { id: _id, createdAt: _c, updatedAt: _u, lastUsedAt: _l, ...fields } = entry
      const saved = await store.update({
        ...fields,
        attach: { kind: 'header', header: 'X-Api-Key' },
        id: 'old-1',
        allowedMethods: ['GET'],
        dailyLimit: null
      })
      expect(saved.ok && saved.entry).toMatchObject({ allowedMethods: ['GET'], dailyLimit: null })
      const reread = await openStore().list()
      expect(reread.ok && reread.value[0]).toMatchObject({
        allowedMethods: ['GET'],
        dailyLimit: null
      })
      expect(await openStore().value('old-1')).toEqual({ ok: true, value: VALUE })
    })
  })
})
