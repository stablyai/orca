// `orca cloud bots …` end to end through main(), with no Orca app: the CLI parses the command, reads
// the API key from the environment and talks only to the (fake) Sandbox Control gateway.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createFakeCloudBotsGateway } from '../../shared/cloud-bots-gateway/cloud-bots-gateway-fake.test-fixture'
import { BOT, CONV, RUN } from '../../shared/cloud-bots/cloud-bots-wire-fixture-samples'

const { callMock, runtimeClientConstructorMock, serveOrcaAppMock, getDefaultUserDataPathMock } =
  vi.hoisted(() => ({
    callMock: vi.fn(),
    runtimeClientConstructorMock: vi.fn(),
    serveOrcaAppMock: vi.fn(),
    getDefaultUserDataPathMock: vi.fn(() => '/tmp/orca-user-data')
  }))

vi.mock('../runtime/client', async () => {
  const { createRuntimeClientModuleMock } = await import('../index-test-harness.js')
  return createRuntimeClientModuleMock({
    callMock,
    runtimeClientConstructorMock,
    serveOrcaAppMock,
    getDefaultUserDataPathMock
  })
})

vi.mock('../runtime/launch', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  serveOrcaApp: serveOrcaAppMock
}))

vi.mock('../runtime/profile/metadata', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getDefaultUserDataPath: getDefaultUserDataPathMock
}))

import { main } from '../index'

let home: string
let out: string[]
let err: string[]

function useGateway(options: Parameters<typeof createFakeCloudBotsGateway>[0] = {}) {
  const gateway = createFakeCloudBotsGateway(options)
  vi.stubGlobal('fetch', gateway.fetch)
  return gateway
}

const lastJson = () => JSON.parse(out.join(''))

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'orca-cloud-bots-'))
  out = []
  err = []
  vi.spyOn(console, 'log').mockImplementation((line: unknown) => void out.push(String(line)))
  vi.spyOn(console, 'error').mockImplementation((line: unknown) => void err.push(String(line)))
  vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => {
    out.push(String(chunk))
    return true
  })
  vi.stubEnv('ORCA_CLOUD_CREDENTIALS_FILE', join(home, 'credentials.json'))
  vi.stubEnv('ORCA_CLOUD_TOKEN', 'orca_sk_test')
  vi.stubEnv('ORCA_CLOUD_API_URL', 'https://cloud.test')
  process.exitCode = undefined
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  runtimeClientConstructorMock.mockReset()
  rmSync(home, { recursive: true, force: true })
  process.exitCode = undefined
})

describe('orca cloud bots via main()', () => {
  it('lists bots and runs through the gateway with the API key, never starting a runtime client', async () => {
    const gateway = useGateway()
    await main(['cloud', 'bots', 'list'], home)
    expect(out.join('\n')).toMatch(/ID +NAME +STATE +YOU CAN/)
    expect(out.join('\n')).toContain(BOT)
    out = []
    await main(['cloud', 'bots', 'runs', '--bot', BOT, '--needs-me', '--json'], home)
    expect(lastJson()).toMatchObject({ ok: true, result: { runs: [{ runId: RUN }] } })
    expect(gateway.calls.map((call) => `${call.method} ${call.path}`)).toEqual([
      'GET /v1/team/cloud-bots',
      `GET /v1/team/cloud-bots/runs?botId=${BOT}&needsMe=1`
    ])
    expect(gateway.calls.every((call) => call.authorization === 'Bearer orca_sk_test')).toBe(true)
    expect(runtimeClientConstructorMock).not.toHaveBeenCalled()
  })

  it('inspects a run: state, tasks, worktrees and pull requests', async () => {
    useGateway()
    await main(['cloud', 'bots', 'inspect', RUN], home)
    const text = out.join('\n')
    expect(text).toContain(RUN)
    expect(text).toContain('Tasks:')
    expect(text).toContain('Worktrees:')
    expect(text).toMatch(/cbw_[0-9a-f]{24}/)
    expect(process.exitCode).toBeUndefined()
  })

  it('starts a run by bot name and follows up in its conversation', async () => {
    const gateway = useGateway()
    await main(
      ['cloud', 'bots', 'ask', 'Payments bot', '--text', 'Fix the flaky test', '--no-pr', '--json'],
      home
    )
    expect(lastJson()).toMatchObject({ ok: true, result: { runId: RUN, conversationId: CONV } })
    expect(gateway.calls[0]?.path).toBe('/v1/team/cloud-bots')
    const ask = gateway.calls.at(-1)!
    expect(ask.path).toBe(`/v1/team/cloud-bots/${BOT}/conversations`)
    expect(ask.body).toMatchObject({ v: 1, text: 'Fix the flaky test', publish: 'off' })
    out = []
    await main(
      [
        'cloud',
        'bots',
        'ask',
        '--run',
        RUN,
        '--text',
        'Also the docs',
        '--idempotency-key',
        'retry-key-1',
        '--json'
      ],
      home
    )
    const follow = gateway.calls.at(-1)!
    expect(follow.path).toBe(`/v1/team/cloud-bots/conversations/${CONV}/messages`)
    expect(follow.body).toEqual({ v: 1, requestId: 'retry-key-1', text: 'Also the docs' })
  })

  it('stops a run', async () => {
    const gateway = useGateway()
    await main(['cloud', 'bots', 'stop', RUN, '--json'], home)
    expect(lastJson()).toMatchObject({ ok: true, result: { run: { runId: RUN } } })
    expect(gateway.calls[0]).toMatchObject({
      method: 'POST',
      path: `/v1/team/cloud-bots/runs/${RUN}/stop`
    })
  })

  it('says a denied run does not exist, the same as a missing one', async () => {
    useGateway({ denied: true })
    await main(['cloud', 'bots', 'inspect', RUN, '--json'], home)
    expect(process.exitCode).toBe(1)
    expect(lastJson()).toMatchObject({ ok: false, error: { code: 'cloud_not_found' } })
  })

  it('names the missing scope for a read-only key', async () => {
    useGateway({ scopes: ['bots:read'] })
    await main(['cloud', 'bots', 'stop', RUN, '--json'], home)
    expect(process.exitCode).toBe(1)
    const body = lastJson()
    expect(body.error).toMatchObject({ code: 'cloud_forbidden', data: { scope: 'bots:write' } })
    expect(body.error.message).toContain('bots:write')
  })

  it('says cloud bots are unavailable when the gateway is off', async () => {
    useGateway({
      answers: {
        'GET /v1/team/cloud-bots': {
          status: 404,
          body: { error: { code: 'not_found', message: 'Cloud bots are not available here.' } }
        }
      }
    })
    await main(['cloud', 'bots', 'list', '--json'], home)
    expect(lastJson()).toMatchObject({ ok: false, error: { code: 'cloud_bots_unavailable' } })
  })

  it('refuses a bad run id and an ask with neither a bot nor a run before any request', async () => {
    const gateway = useGateway()
    await main(['cloud', 'bots', 'stop', 'run-1', '--json'], home)
    expect(lastJson()).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    out = []
    await main(['cloud', 'bots', 'ask', '--text', 'hi', '--json'], home)
    expect(lastJson()).toMatchObject({ ok: false, error: { code: 'invalid_argument' } })
    expect(gateway.calls).toEqual([])
  })

  it('offers a retry key when the request may have gone through', async () => {
    useGateway({ offline: true })
    await main(
      ['cloud', 'bots', 'ask', BOT, '--text', 'hi', '--idempotency-key', 'keep-this-1', '--json'],
      home
    )
    const body = lastJson()
    expect(body.error.code).toBe('cloud_unreachable')
    expect(body.error.data.nextSteps[0]).toContain('--idempotency-key keep-this-1')
  })

  it('shows the bots commands in cloud help', async () => {
    await main(['cloud', '--help'], home)
    expect(out.join('')).toMatch(/bots ask +Ask a cloud bot/)
    expect(out.join('')).toMatch(/bots stop +Stop a cloud bot run/)
    expect(out.join('')).toMatch(/bots inspect +Show one cloud bot run/)
  })
})
