import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Actor, BrokerRequest, EngineContext, SessionState } from '../contracts'
import { execProcess } from '../runner/orca/orca-cli'
import { createSessionRecords, type SessionRecord } from '../runner/orca/session-records'
import { createBroker, type Broker } from './index'
import { hashSessionToken, newSessionToken } from './session-token'

const app: Actor = { kind: 'machine', memberId: 'm', machineId: 'pc', role: 'owner' }
const first = newSessionToken()
const second = newSessionToken()

let folder: string
let broker: Broker
let states: Record<string, SessionState>
let asked: BrokerRequest[]
let appIsOpen: boolean
let records: ReturnType<typeof createSessionRecords>

const record = (id: string, token: string, more: Partial<SessionRecord> = {}): SessionRecord => ({
  id,
  ticketId: `t-${id}`,
  kind: 'repo',
  workspacePath: `/work/${id}`,
  worktreeId: 'w',
  branch: `quibo/${id}`,
  terminalHandle: 'h',
  paneKey: null,
  broker: { tokenHash: hashSessionToken(token), repository: `/apps/${id}` },
  ...more
})
const turnOn = (machineId: string) =>
  writeFile(
    join(folder, 'quibo-credential-broker.json'),
    JSON.stringify({ version: 1, organisations: [{ orgId: 'o', machineId, repositories: {} }] })
  )

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  folder = await mkdtemp(join(tmpdir(), 'quibo-broker-'))
  records = createSessionRecords(join(folder, 'state'))
  states = { one: 'live', two: 'live' }
  asked = []
  appIsOpen = true
  const options = {
    orcaRunner: { stateDir: join(folder, 'state'), userDataPath: folder },
    dispatcher: { machineId: 'pc' }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the broker reads only these parts
  const context = {
    config: { dsn: '', host: '127.0.0.1', port: 1, runner: 'orca', options },
    runner: { state: async ({ id }: { id: string }) => states[id] }
  } as unknown as EngineContext
  // As the app does it: it only gets an id, and asks the engine what that stands for.
  broker = createBroker(context, async (id) => {
    if (!appIsOpen) {
      throw new Error('closed')
    }
    const request = await broker.take(app, id)
    if (request) {
      asked.push(request)
    }
    expect(await broker.take(app, id)).toBeNull()
    return { ok: true, output: 'done' }
  })
  await records.write(record('one', first))
  await records.write(record('two', second))
  await turnOn('pc')
})
afterEach(() => {
  vi.restoreAllMocks()
  return rm(folder, { recursive: true, force: true })
})

describe('an agent asking for an operation', () => {
  it('reaches only what its own session was started for, whatever it says', async () => {
    await broker.answerAgent(second, { kind: 'push' })
    expect(asked).toMatchObject([
      {
        by: 'agent',
        who: 'two',
        repository: '/apps/two',
        workspacePath: '/work/two',
        branch: 'quibo/two',
        base: 'main',
        operation: { kind: 'push' }
      }
    ])
    for (const more of [{ branch: 'main' }, { repository: '/apps/one' }, { who: 'one' }]) {
      await expect(broker.answerAgent(second, { kind: 'push', ...more })).rejects.toThrow()
    }
    expect(asked).toHaveLength(1)
  })

  it('is refused anything that is not on the list', async () => {
    for (const operation of [
      { kind: 'gh-read', args: ['api', 'user'] },
      { kind: 'fetch', branch: 'main' },
      { kind: 'pr-merge' },
      { kind: 'launch', worktreeId: 'w', agent: 'claude', prompt: '', env: {}, scripts: {} },
      'push'
    ]) {
      await expect(broker.answerAgent(first, operation)).rejects.toMatchObject({ code: 'invalid' })
    }
    expect(asked).toEqual([])
  })

  it('stops working when its session ends, or when the switch is off', async () => {
    const refused = (token: string) =>
      expect(broker.answerAgent(token, { kind: 'pr-view' })).rejects.toMatchObject({
        code: 'unauthorized'
      })
    await refused(newSessionToken())
    await refused('')
    states.one = 'dead'
    await refused(first)
    states.one = 'cannot-tell'
    await refused(first)
    states.one = 'live'
    for (const over of [{ closed: true }, { finished: { summary: '', commit: null } }]) {
      await records.write(record('one', first, over))
      await refused(first)
    }
    await turnOn('another-computer')
    await refused(second)
    expect(asked).toEqual([])
  })

  it('keeps no token on disk, only its hash', async () => {
    const stored = await readFile(join(folder, 'state', 'one.json'), 'utf8')
    expect(stored).not.toContain(first)
    expect(stored).toContain(hashSessionToken(first))
  })
})

describe('the switch', () => {
  it('leaves every call exactly as it was while it is off', async () => {
    await rm(join(folder, 'quibo-credential-broker.json'))
    const scope = { who: 'x', repository: '/a', workspacePath: null, branch: 'b' }
    expect(await broker.execFor(execProcess, scope)).toBe(execProcess)
  })

  it('never counts as off when it cannot be read', async () => {
    await writeFile(join(folder, 'quibo-credential-broker.json'), '{')
    const scope = { who: 'x', repository: '/a', workspacePath: null, branch: 'b' }
    await expect(broker.execFor(execProcess, scope)).rejects.toThrow('could not be read')
  })

  it('sends every GitHub call of the engine through the app, and none past it', async () => {
    const own = vi.fn(async () => ({ code: 0, stdout: '' }))
    const scope = { who: 'x', repository: '/a', workspacePath: null, branch: 'b' }
    const exec = await broker.execFor(own, scope)
    await exec('git', ['push', 'origin', 'HEAD:refs/heads/b'], '/a')
    await exec('git', ['fetch', 'origin', '+refs/heads/main:refs/remotes/origin/main'], '/a')
    await exec('gh', ['pr', 'list', '-R', 'example/shop'], '/a')
    expect(own).not.toHaveBeenCalled()
    expect(asked.map(({ operation }) => operation.kind)).toEqual(['push', 'fetch', 'gh-read'])
    vi.stubEnv('INVENTED_TOKEN', 'x')
    await exec('pnpm', ['run', 'generate'], '/a')
    expect(own).toHaveBeenCalledWith(
      'pnpm',
      ['run', 'generate'],
      '/a',
      expect.objectContaining({ INVENTED_TOKEN: '' }),
      undefined
    )
    vi.unstubAllEnvs()
    appIsOpen = false
    await expect(exec('git', ['push', 'origin', 'HEAD:refs/heads/b'], '/a')).rejects.toMatchObject({
      code: 'offline'
    })
    expect(own).toHaveBeenCalledTimes(1)
  })
})
