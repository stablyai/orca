import { request, type IncomingHttpHeaders } from 'node:http'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ApiKeyEntry } from '../../shared/api-keys/api-keys-types'
import type { ApiKeyAgentDeps } from './api-key-agent'
import { ENTRIES, entry, setup, terminalAgent, VALUES } from './api-key-agent.test-fixtures'
import {
  API_KEY_RUN_NOT_RECORDED_DETAIL,
  apiKeyEnvForBotLaunch,
  apiKeyEnvForRun,
  endApiKeyRun,
  programName,
  renewApiKeyRun,
  shownCommandLine
} from './api-key-env'
import { API_KEY_GATEWAY_STATUS_HEADER, ApiKeyGateway } from './api-key-gateway'
import {
  API_KEY_GRANT_MAX_MS,
  API_KEY_RUN_LEASE_MS,
  ApiKeyGrants,
  type ApiKeyGrantFields
} from './api-key-grants'

const PLACEHOLDER = 'orca-placeholder-send-through-ASK_BASE_URL'
const noValueIn = (text: string) => Object.values(VALUES).filter((value) => text.includes(value))

let clock = 1_000
const gateways: ApiKeyGateway[] = []
afterEach(() => {
  vi.restoreAllMocks()
  for (const gateway of gateways.splice(0)) {
    gateway.close()
  }
  clock = 1_000
})

function gatewayFor(deps: ApiKeyAgentDeps): ApiKeyGateway {
  const gateway = new ApiKeyGateway(
    async () => deps,
    () => clock
  )
  gateways.push(gateway)
  return gateway
}

async function startRun(keys: string[], fake = setup()) {
  const gateway = gatewayFor(fake.deps)
  const run = await apiKeyEnvForRun(fake.deps, gateway, terminalAgent, {
    keys,
    command: ['/usr/bin/node', 'app.js', '--token=abc']
  })
  if (run.status !== 'ok') {
    throw new Error(`run did not start: ${run.status}`)
  }
  return { ...fake, gateway, run }
}

type Answer = { status: number; headers: IncomingHttpHeaders; body: string }

function send(
  url: string,
  init: { method?: string; headers?: Record<string, string>; body?: string } = {}
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = request(url, { method: init.method ?? 'GET', headers: init.headers }, (res) => {
      const chunks: Buffer[] = []
      res.on('data', (chunk: Buffer) => chunks.push(chunk))
      res.on('end', () =>
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: Buffer.concat(chunks).toString('utf8')
        })
      )
    })
    req.on('error', reject)
    req.end(init.body)
  })
}

/** What main's fetch was handed. A header set twice would read `a, b` here. */
function sent(fetch: ReturnType<typeof setup>['fetch'], at = 0) {
  const [url, init] = fetch.mock.calls[at]
  return { url: String(url), headers: new Headers(init?.headers), body: init?.body }
}

describe('ApiKeyGrants', () => {
  const fields: ApiKeyGrantFields = {
    owner: 'run-1',
    entryId: 'ask',
    keyName: 'ASK',
    caller: { kind: 'local-cli', id: null, verified: false },
    approval: 'touch-id',
    launch: 'keys-run'
  }

  it('lapses a lease nobody renews, holds one that is renewed, and never past the limit', () => {
    let now = 0
    const grants = new ApiKeyGrants(() => now)
    const grant = grants.add(fields, API_KEY_RUN_LEASE_MS)!
    expect(grants.live(grant.token)).toBe(grant)
    now = API_KEY_RUN_LEASE_MS - 1
    expect(grants.renew('run-1', API_KEY_RUN_LEASE_MS)).toBe(true)
    now += API_KEY_RUN_LEASE_MS - 1
    expect(grants.live(grant.token)).toBe(grant)
    now += 1
    expect(grants.live(grant.token)).toBeNull()
    expect(grants.renew('run-1', API_KEY_RUN_LEASE_MS)).toBe(false)

    now = 0
    const long = grants.add(fields, API_KEY_GRANT_MAX_MS * 2)!
    now = API_KEY_GRANT_MAX_MS - 1
    expect(grants.renew('run-1', API_KEY_RUN_LEASE_MS)).toBe(true)
    now = API_KEY_GRANT_MAX_MS
    expect(grants.live(long.token)).toBeNull()
  })

  it("ends one owner's grants and leaves the rest", () => {
    const grants = new ApiKeyGrants(() => 0)
    const mine = grants.add(fields, API_KEY_RUN_LEASE_MS)!
    const theirs = grants.add({ ...fields, owner: 'run-2' }, API_KEY_RUN_LEASE_MS)!
    grants.end('run-1')
    expect(grants.live(mine.token)).toBeNull()
    expect(grants.live(theirs.token)).toBe(theirs)
    expect(grants.live('A'.repeat(43))).toBeNull()
  })
})

describe('apiKeyEnvForRun', () => {
  it('gives the program a placeholder and a gateway address per key, never a value', async () => {
    const { run, gateway, audit } = await startRun(['ASK', 'ALLOW'])
    const origin = await gateway.origin()
    expect(Object.keys(run.env).sort()).toEqual(['ALLOW', 'ALLOW_BASE_URL', 'ASK', 'ASK_BASE_URL'])
    expect(run.env.ASK).toBe(PLACEHOLDER)
    expect(run.env.ASK_BASE_URL).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[\w-]{43}\/api\.svc\.test$/)
    expect(run.env.ASK_BASE_URL.startsWith(`${origin}/`)).toBe(true)
    expect(run.env.ASK_BASE_URL.split('/')[3]).not.toBe(run.env.ALLOW_BASE_URL.split('/')[3])
    expect(noValueIn(JSON.stringify(run))).toEqual([])
    expect(audit).toHaveLength(4)
    expect(audit[0]).toMatchObject({ action: 'key-env', launch: 'keys-run', program: 'node' })
    expect(audit.map((line) => [line.keyName, line.result])).toEqual([
      ['ASK', 'started'],
      ['ALLOW', 'started'],
      ['ASK', 'granted'],
      ['ALLOW', 'granted']
    ])
    expect(audit[2]?.useId).toBe(audit[0]?.useId)
    expect(audit[3]?.useId).toBe(audit[1]?.useId)
    expect(audit[0]?.useId).not.toBe(audit[1]?.useId)
    expect(JSON.stringify(audit)).not.toContain('--token=abc')
  })

  it('makes no grant, and the program does not run, when the started lines cannot be written', async () => {
    const fake = setup()
    fake.breakAudit()
    const gateway = gatewayFor(fake.deps)
    const add = vi.spyOn(gateway.grants, 'add')
    const run = await apiKeyEnvForRun(fake.deps, gateway, terminalAgent, {
      keys: ['ASK', 'ALLOW'],
      command: ['node']
    })
    expect(run).toEqual({ status: 'failed', detail: API_KEY_RUN_NOT_RECORDED_DETAIL })
    expect(add).not.toHaveBeenCalled()
  })

  it('makes no grant when the person declines, and refuses a key kept from programs unasked', async () => {
    const declined = setup({ allowed: false, reason: 'declined' })
    const gateway = gatewayFor(declined.deps)
    const add = vi.spyOn(gateway.grants, 'add')
    const run = await apiKeyEnvForRun(declined.deps, gateway, terminalAgent, {
      keys: ['ASK'],
      command: ['node']
    })
    expect(run.status).toBe('denied')
    expect(add).not.toHaveBeenCalled()

    const kept = setup()
    const noEnv = await apiKeyEnvForRun(kept.deps, gatewayFor(kept.deps), terminalAgent, {
      keys: ['NOENV'],
      command: ['node']
    })
    expect(noEnv.status).toBe('env_not_allowed')
    expect(kept.decide).not.toHaveBeenCalled()
  })

  it('records every key of a run that failed partway as failed, and ends the grants it made', async () => {
    const fake = setup()
    const gateway = gatewayFor(fake.deps)
    const realAdd = gateway.grants.add.bind(gateway.grants)
    const made: ReturnType<typeof realAdd>[] = []
    vi.spyOn(gateway.grants, 'add')
      .mockImplementationOnce((fields, leaseMs) => {
        const grant = realAdd(fields, leaseMs)
        made.push(grant)
        return grant
      })
      .mockReturnValueOnce(null)
    const run = await apiKeyEnvForRun(fake.deps, gateway, terminalAgent, {
      keys: ['ASK', 'ALLOW'],
      command: ['node']
    })
    expect(run.status).toBe('failed')
    expect(fake.audit.map((line) => [line.keyName, line.result])).toEqual([
      ['ASK', 'started'],
      ['ALLOW', 'started'],
      ['ASK', 'failed'],
      ['ALLOW', 'failed']
    ])
    const first = made[0]
    expect(first).not.toBeNull()
    expect(first && gateway.grants.live(first.token)).toBeNull()
  })

  it('shows control, zero-width and bidi characters in the command as visible escapes', () => {
    const shown = shownCommandLine(['node', 'a.js', 'x\nKey: OTHER (Other)', 'ok\u202etxt.exe'])
    expect(shown).toBe("node a.js 'x\\u000aKey: OTHER (Other)' 'ok\\u202etxt.exe'")
    expect(programName('/tmp/run\rme')).toBe('run\\u000dme')
    expect(shownCommandLine(['./bin/tool', '--flag=a,b'])).toBe('./bin/tool --flag=a,b')
    expect(
      shownCommandLine(['x', 'a\u061cb\u00ad', 'c\u2060\u2064d', 'e\u{e0041}', 'f\ud800'])
    ).toBe("x 'a\\u061cb\\u00ad' 'c\\u2060\\u2064d' 'e\\u{e0041}' 'f\\ud800'")
  })

  it('shows a line break and the text of its escape differently', () => {
    const lineBreak = shownCommandLine(['x', 'a\nb'])
    const escapeText = shownCommandLine(['x', 'a\\u000ab'])
    expect(lineBreak).toBe("x 'a\\u000ab'")
    expect(escapeText).toBe("x 'a\\\\u000ab'")
    expect(shownCommandLine(['x', "a\\'b"])).toBe("x 'a\\\\'\\''b'")
    expect(programName('C:\\tools\\run\u000ame.exe')).toBe('run\\u000ame.exe')
  })

  it('refuses, unasked and unrecorded, a command too long to show in full', async () => {
    const fake = setup()
    const long = ['node', 'x'.repeat(700)]
    expect(shownCommandLine(long)).toBe(long.join(' '))
    const run = await apiKeyEnvForRun(fake.deps, gatewayFor(fake.deps), terminalAgent, {
      keys: ['ASK'],
      command: long
    })
    expect(run.status).toBe('invalid_request')
    expect(fake.decide).not.toHaveBeenCalled()
    expect(fake.audit).toEqual([])
  })

  it('refuses a key renamed between two lookups, which would give two names one use id', async () => {
    let lookups = 0
    const fake = setup(undefined, () => {
      lookups += 1
      return [entry('ask', { name: lookups === 1 ? 'OLD' : 'NEW' })]
    })
    const gateway = gatewayFor(fake.deps)
    const add = vi.spyOn(gateway.grants, 'add')
    const run = await apiKeyEnvForRun(fake.deps, gateway, terminalAgent, {
      keys: ['OLD', 'NEW'],
      command: ['node']
    })
    expect(run.status).toBe('invalid_request')
    expect(fake.decide).not.toHaveBeenCalled()
    expect(add).not.toHaveBeenCalled()
  })

  it('records every started key as failed, and grants nothing, when the gateway cannot start', async () => {
    const fake = setup()
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const port = {
      grants: new ApiKeyGrants(() => clock),
      origin: async (): Promise<string> => {
        throw new Error('listen EADDRINUSE')
      }
    }
    const add = vi.spyOn(port.grants, 'add')
    const run = await apiKeyEnvForRun(fake.deps, port, terminalAgent, {
      keys: ['ASK', 'ALLOW'],
      command: ['node']
    })
    expect(run.status).toBe('failed')
    expect(add).not.toHaveBeenCalled()
    expect(fake.audit.map((line) => [line.keyName, line.result])).toEqual([
      ['ASK', 'started'],
      ['ALLOW', 'started'],
      ['ASK', 'failed'],
      ['ALLOW', 'failed']
    ])
    expect(fake.audit[2]?.useId).toBe(fake.audit[0]?.useId)
    expect(fake.audit[3]?.useId).toBe(fake.audit[1]?.useId)
  })

  it("ends the run's grants when the CLI says the program exited", async () => {
    const { run, gateway, fetch } = await startRun(['ASK'])
    expect(renewApiKeyRun(gateway, run.runId)).toEqual({ status: 'ok' })
    expect(endApiKeyRun(gateway, run.runId)).toEqual({ status: 'ended' })
    expect(renewApiKeyRun(gateway, run.runId)).toEqual({ status: 'ended' })
    const after = await send(`${run.env.ASK_BASE_URL}/v1`)
    expect(after.status).toBe(401)
    expect(after.headers[API_KEY_GATEWAY_STATUS_HEADER]).toBe('grant_ended')
    expect(fetch).not.toHaveBeenCalled()
  })
})

describe('apiKeyEnvForBotLaunch', () => {
  it("grants a bot only the keys it is allowed, and a relaunch ends the last launch's", async () => {
    const { deps } = setup()
    const gateway = gatewayFor(deps)
    const tokenOf = (env: Record<string, string>) => env.ALLOW_BASE_URL.split('/')[3]
    const first = await apiKeyEnvForBotLaunch(deps, gateway, {
      botId: 'bot-1',
      sessionId: 's1',
      fence: 1
    })
    expect(Object.keys(first).sort()).toEqual(['ALLOW', 'ALLOW_BASE_URL'])
    expect(noValueIn(JSON.stringify(first))).toEqual([])
    expect(
      await apiKeyEnvForBotLaunch(deps, gateway, { botId: 'bot-2', sessionId: 's2', fence: 1 })
    ).toEqual({})
    const second = await apiKeyEnvForBotLaunch(deps, gateway, {
      botId: 'bot-1',
      sessionId: 's1',
      fence: 2
    })
    expect(gateway.grants.live(tokenOf(first))).toBeNull()
    expect(gateway.grants.live(tokenOf(second))).not.toBeNull()
  })

  it("lets an older launch that gets here late neither get keys nor end the newer launch's", async () => {
    const fake = setup()
    const gateway = gatewayFor(fake.deps)
    const newer = await apiKeyEnvForBotLaunch(fake.deps, gateway, {
      botId: 'bot-1',
      sessionId: 's1',
      fence: 2
    })
    const lines = fake.audit.length
    const older = await apiKeyEnvForBotLaunch(fake.deps, gateway, {
      botId: 'bot-1',
      sessionId: 's1',
      fence: 1
    })
    expect(older).toEqual({})
    expect(gateway.grants.live(newer.ALLOW_BASE_URL.split('/')[3])).not.toBeNull()
    expect(fake.audit).toHaveLength(lines)
    // The same fence again is a newer try of that launch: it takes over from the first.
    const again = await apiKeyEnvForBotLaunch(fake.deps, gateway, {
      botId: 'bot-1',
      sessionId: 's1',
      fence: 2
    })
    expect(gateway.grants.live(newer.ALLOW_BASE_URL.split('/')[3])).toBeNull()
    expect(gateway.grants.live(again.ALLOW_BASE_URL.split('/')[3])).not.toBeNull()
  })

  it('records a started line before each grant, and grants nothing when it cannot be written', async () => {
    const fake = setup()
    const gateway = gatewayFor(fake.deps)
    const add = vi.spyOn(gateway.grants, 'add')
    await apiKeyEnvForBotLaunch(fake.deps, gateway, { botId: 'bot-1', sessionId: 's1', fence: 1 })
    expect(fake.audit.map((line) => [line.keyName, line.result])).toEqual([
      ['ALLOW', 'started'],
      ['ALLOW', 'granted']
    ])
    expect(fake.audit[1]?.useId).toBe(fake.audit[0]?.useId)

    fake.breakAudit()
    add.mockClear()
    expect(
      await apiKeyEnvForBotLaunch(fake.deps, gateway, { botId: 'bot-1', sessionId: 's2', fence: 1 })
    ).toEqual({})
    expect(add).not.toHaveBeenCalled()
  })

  it('grants nothing for a launch that a relaunch of the chat overtook', async () => {
    for (const held of ['list', 'started line'] as const) {
      const fake = setup()
      const gateway = gatewayFor(fake.deps)
      const add = vi.spyOn(gateway.grants, 'add')
      let release = (): void => undefined
      const wait = new Promise<void>((resolve) => {
        release = resolve
      })
      // Resolves once the first launch reaches the held step, so the relaunch overtakes it there.
      let reached = (): void => undefined
      const atHold = new Promise<void>((resolve) => {
        reached = resolve
      })
      const hold = async (): Promise<void> => {
        reached()
        await wait
      }
      const { list } = fake.deps.store
      const { append } = fake.deps.audit
      if (held === 'list') {
        vi.spyOn(fake.deps.store, 'list').mockImplementationOnce(async () => (await hold(), list()))
      } else {
        vi.spyOn(fake.deps.audit, 'append').mockImplementationOnce(
          async (one) => (await hold(), append(one))
        )
      }
      const first = apiKeyEnvForBotLaunch(fake.deps, gateway, {
        botId: 'bot-1',
        sessionId: 's1',
        fence: 1
      })
      await atHold
      const second = await apiKeyEnvForBotLaunch(fake.deps, gateway, {
        botId: 'bot-1',
        sessionId: 's1',
        fence: 2
      })
      release()
      expect(await first).toEqual({})
      expect(add).toHaveBeenCalledTimes(1)
      expect(gateway.grants.live(second.ALLOW_BASE_URL.split('/')[3])).not.toBeNull()
      const results = new Map<string, string[]>()
      for (const line of fake.audit) {
        results.set(line.useId ?? '', [...(results.get(line.useId ?? '') ?? []), line.result])
      }
      // Held at its started line, the overtaken launch records that it failed; held before that,
      // it records nothing. Only the relaunch's use is granted.
      expect([...results.values()].sort()).toEqual(
        held === 'list'
          ? [['started', 'granted']]
          : [
              ['started', 'failed'],
              ['started', 'granted']
            ]
      )
    }
  })

  it('leaves out, with a log line, a key whose variable another key already fills, and logs a launch the grant table turns away', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    const allowBot = { mode: 'allow' as const, callers: [{ kind: 'bot' as const, botId: 'bot-1' }] }
    const twins = [
      entry('allow', { agentAccess: allowBot }),
      entry('twin', { envName: 'ALLOW', agentAccess: allowBot })
    ]
    const fake = setup(undefined, () => twins)
    const gateway = gatewayFor(fake.deps)
    const env = await apiKeyEnvForBotLaunch(fake.deps, gateway, {
      botId: 'bot-1',
      sessionId: 's1',
      fence: 1
    })
    expect(Object.keys(env).sort()).toEqual(['ALLOW', 'ALLOW_BASE_URL'])
    expect(warn).toHaveBeenCalledTimes(1)

    warn.mockClear()
    vi.spyOn(gateway.grants, 'add').mockReturnValue(null)
    expect(
      await apiKeyEnvForBotLaunch(fake.deps, gateway, { botId: 'bot-1', sessionId: 's2', fence: 1 })
    ).toEqual({})
    expect(warn).toHaveBeenCalledTimes(1)
    expect(fake.audit.slice(-2).map((line) => line.result)).toEqual(['started', 'failed'])
  })
})

describe('the gateway listener', () => {
  const echo = (header: string) =>
    vi.fn<typeof globalThis.fetch>(async (_url, init) => {
      const value = new Headers(init?.headers).get(header) ?? ''
      return new Response(JSON.stringify({ youSent: value }), {
        status: 200,
        headers: { 'x-echo': value, 'content-type': 'application/json' }
      })
    })

  it('stops a listener still starting when the gateway closes, and starts afresh after', async () => {
    const gateway = gatewayFor(setup().deps)
    const starting = gateway.origin()
    gateway.close()
    await expect(starting).rejects.toThrow()
    expect(await gateway.origin()).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/)
  })

  it("puts the real key in the key's header in place of the program's, and scrubs it from the answer", async () => {
    const fake = setup()
    fake.deps.fetch = echo('X-Api-Key')
    const { run, audit, remembered } = await startRun(['ASK'], fake)
    const answer = await send(`${run.env.ASK_BASE_URL}/v1/items?q=1`, {
      method: 'POST',
      headers: { 'X-Api-Key': PLACEHOLDER, 'X-Note': PLACEHOLDER, 'Content-Type': 'text/plain' },
      body: `note ${PLACEHOLDER}`
    })
    const out = sent(vi.mocked(fake.deps.fetch))
    expect(out.url).toBe('https://api.svc.test/v1/items?q=1')
    expect(out.headers.get('x-api-key')).toBe(VALUES.ask)
    expect(out.headers.get('x-note')).toBe(PLACEHOLDER)
    expect(await new Response(out.body).text()).toBe(`note ${PLACEHOLDER}`)
    expect(answer.status).toBe(200)
    expect(JSON.parse(answer.body)).toEqual({ youSent: '[redacted]' })
    expect(answer.headers['x-echo']).toBe('[redacted]')
    expect(remembered).toEqual([VALUES.ask])
    expect(audit.at(-1)).toMatchObject({
      action: 'key-http',
      host: 'api.svc.test',
      method: 'POST',
      launch: 'keys-run',
      program: 'node',
      approval: 'touch-id',
      result: '200'
    })
  })

  it('replaces a query parameter slot and keeps a header prefix', async () => {
    const entries: ApiKeyEntry[] = [
      entry('ask', { attach: { kind: 'query', param: 'api_key' } }),
      entry('allow', { attach: { kind: 'header', header: 'Authorization', prefix: 'Bearer ' } })
    ]
    const fake = setup(undefined, () => entries)
    const { run, fetch } = await startRun(['ASK', 'ALLOW'], fake)
    await send(`${run.env.ASK_BASE_URL}/v1/search?q=cats&api_key=mine&api_key=again`)
    await send(`${run.env.ALLOW_BASE_URL}/v1/me`, {
      headers: { Authorization: 'Bearer orca-placeholder-send-through-ALLOW_BASE_URL' }
    })
    expect(sent(fetch, 0).url).toBe(`https://api.svc.test/v1/search?q=cats&api_key=${VALUES.ask}`)
    expect(sent(fetch, 1).headers.get('authorization')).toBe(`Bearer ${VALUES.allow}`)
  })

  it('refuses an unknown or lapsed grant, another host, a page, and a key turned to never', async () => {
    let entries = ENTRIES
    const fake = setup(undefined, () => entries)
    const { run, gateway, fetch, audit } = await startRun(['ASK'], fake)
    const base = run.env.ASK_BASE_URL
    const origin = await gateway.origin()
    const refusal = (answer: Answer) => [
      answer.status,
      answer.headers[API_KEY_GATEWAY_STATUS_HEADER]
    ]

    expect(refusal(await send(`${origin}/${'A'.repeat(43)}/api.svc.test/v1`))).toEqual([
      401,
      'grant_ended'
    ])
    expect(refusal(await send(`${base.replace('api.svc.test', 'evil.test')}/v1`))).toEqual([
      403,
      'host_not_allowed'
    ])
    expect(audit.at(-1)).toMatchObject({ result: 'host_not_allowed', launch: 'keys-run' })
    expect(refusal(await send(`${base}/v1`, { headers: { Origin: 'https://page.test' } }))).toEqual(
      [403, 'denied']
    )
    expect(refusal(await send(`${base}/v1`, { headers: { Host: 'rebound.test' } }))).toEqual([
      403,
      'denied'
    ])
    entries = ENTRIES.map((key) =>
      key.id === 'ask' ? { ...key, agentAccess: { mode: 'never' as const } } : key
    )
    expect(refusal(await send(`${base}/v1`))).toEqual([403, 'denied'])
    expect(audit.at(-1)).toMatchObject({ result: 'denied', approval: 'none' })
    entries = ENTRIES
    clock += API_KEY_RUN_LEASE_MS
    expect(refusal(await send(`${base}/v1`))).toEqual([401, 'grant_ended'])
    expect(fetch).not.toHaveBeenCalled()
  })

  it('refuses a request whose grant ended while its body was still arriving', async () => {
    const { run, gateway, fetch, counted } = await startRun(['ASK'])
    const realLive = gateway.grants.live.bind(gateway.grants)
    let checked: () => void = () => {}
    const firstCheck = new Promise<void>((resolve) => (checked = resolve))
    vi.spyOn(gateway.grants, 'live').mockImplementationOnce((token) => {
      checked()
      return realLive(token)
    })
    const answer = new Promise<Answer>((resolve, reject) => {
      const req = request(
        `${run.env.ASK_BASE_URL}/v1`,
        { method: 'POST', headers: { 'content-length': '4' } },
        (res) => {
          const chunks: Buffer[] = []
          res.on('data', (chunk: Buffer) => chunks.push(chunk))
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString('utf8')
            })
          )
        }
      )
      req.on('error', reject)
      req.write('ab')
      void firstCheck.then(() => {
        endApiKeyRun(gateway, run.runId)
        req.end('cd')
      })
    })
    const ended = await answer
    expect(ended.status).toBe(401)
    expect(ended.headers[API_KEY_GATEWAY_STATUS_HEADER]).toBe('grant_ended')
    expect(fetch).not.toHaveBeenCalled()
    expect(counted).toEqual([])
  })

  it('refuses, uncounted, a request whose grant ended while Orca read the key', async () => {
    const { run, gateway, deps, fetch, counted, audit } = await startRun(['ASK'])
    const list = deps.store.list
    deps.store.list = async () => {
      endApiKeyRun(gateway, run.runId)
      return list()
    }
    const ended = await send(`${run.env.ASK_BASE_URL}/v1`)
    expect(ended.status).toBe(403)
    expect(ended.headers[API_KEY_GATEWAY_STATUS_HEADER]).toBe('denied')
    expect(fetch).not.toHaveBeenCalled()
    expect(counted).toEqual([])
    expect(audit.at(-1)).toMatchObject({ keyName: 'ASK', result: 'denied' })
  })

  it("sends nothing when the grant ends, or the key turns to never, while Orca reads the key's value", async () => {
    let entries = ENTRIES
    const { run, gateway, deps, fetch, audit } = await startRun(
      ['ASK'],
      setup(undefined, () => entries)
    )
    const valueWithEntry = deps.store.valueWithEntry
    deps.store.valueWithEntry = async (id) => {
      entries = ENTRIES.map((key) =>
        key.id === 'ask' ? { ...key, agentAccess: { mode: 'never' as const } } : key
      )
      return valueWithEntry(id)
    }
    const turnedOff = await send(`${run.env.ASK_BASE_URL}/v1`)
    expect(turnedOff.status).toBe(403)
    expect(turnedOff.headers[API_KEY_GATEWAY_STATUS_HEADER]).toBe('denied')
    expect(audit.at(-1)).toMatchObject({ approval: 'touch-id', result: 'denied' })

    entries = ENTRIES
    deps.store.valueWithEntry = async (id) => {
      endApiKeyRun(gateway, run.runId)
      return valueWithEntry(id)
    }
    const ended = await send(`${run.env.ASK_BASE_URL}/v1`)
    expect(ended.status).toBe(403)
    expect(ended.headers[API_KEY_GATEWAY_STATUS_HEADER]).toBe('denied')
    expect(audit.at(-1)).toMatchObject({ approval: 'touch-id', result: 'denied' })
    expect(fetch).not.toHaveBeenCalled()
  })

  it("counts each request but not the grant, and refuses off the key's methods or past its daily limit without asking", async () => {
    const entries = [entry('ask', { allowedMethods: ['GET'], dailyLimit: 2 })]
    const { run, fetch, audit, decide, counted } = await startRun(
      ['ASK'],
      setup(undefined, () => entries)
    )
    const url = `${run.env.ASK_BASE_URL}/v1`
    const refusal = (answer: Answer) => [
      answer.status,
      answer.headers[API_KEY_GATEWAY_STATUS_HEADER]
    ]
    expect(decide).toHaveBeenCalledTimes(1)
    expect(counted).toEqual([])

    expect(refusal(await send(url, { method: 'DELETE' }))).toEqual([405, 'method_not_allowed'])
    expect(counted).toEqual([])
    expect((await send(url)).status).toBe(200)
    expect((await send(url)).status).toBe(200)
    const over = await send(url)
    expect(refusal(over)).toEqual([429, 'daily_limit_reached'])
    expect(decide).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(2)
    expect(counted).toEqual(['ask', 'ask'])
    expect(audit.at(-1)).toMatchObject({
      action: 'key-http',
      approval: 'denied',
      launch: 'keys-run',
      result: 'daily_limit_reached'
    })
  })
})
