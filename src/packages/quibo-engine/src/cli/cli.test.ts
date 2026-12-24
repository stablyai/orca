import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { TEST_DSN_ENV } from '../contracts'
import { createEngine } from '../engine'
import { connectFromEnvironment } from './engine-connection'
import { runCli } from './index'

describe.skipIf(!process.env[TEST_DSN_ENV])('ticket CLI', () => {
  let temp: TemporaryDatabase
  let engine: ReturnType<typeof createEngine>
  let output: string[]
  const config = { host: '127.0.0.1', port: 0, runner: 'fake' as const }

  const run = async (...argv: string[]): Promise<{ code: number; text: string }> => {
    output = []
    const code = await runCli(argv)
    return { code, text: output.join('\n') }
  }

  beforeEach(async () => {
    const capture = (line: unknown): void => void output.push(String(line))
    vi.spyOn(console, 'log').mockImplementation(capture)
    vi.spyOn(console, 'error').mockImplementation(capture)
    temp = await createTemporaryDatabase()
  })

  afterEach(async () => {
    await engine.dispatcher.stop()
    await engine.api.close()
    await engine.db.close()
    await temp.drop()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  it('takes a ticket to done, and only a person token approves it', async () => {
    vi.stubEnv('QUIBO_ENGINE_DSN', temp.dsn)
    const init = ['init', '--owner', 'Owner', '--computer', 'laptop']
    const person = (await run(...init)).text
    expect((await run(...init)).code).toBe(1)

    // The dispatcher's host id is only known after it is registered, so it is filled in below.
    const dispatcher: { intervalMs: number; machineId?: string } = { intervalMs: 700 }
    engine = createEngine({ ...config, dsn: temp.dsn, options: { dispatcher } })
    vi.stubEnv('QUIBO_ENGINE_URL', (await engine.api.listen()).url)
    vi.stubEnv('QUIBO_ENGINE_TOKEN', person)
    await run('machine', 'add', 'mini')
    expect((await run('run-agents', 'on', 'laptop')).code).toBe(1)
    await run('run-agents', 'on', 'mini')
    const agent = (await run('token', 'issue', 'mini')).text
    const connection = connectFromEnvironment()
    dispatcher.machineId = (await connection.call('machines', 'list')).find(
      (machine) => machine.name === 'mini'
    )!.id

    await run('project', 'add', 'demo')
    await connection.call('workflows', 'save', {
      name: 'reviewed',
      steps: [{ name: 'ship', needsApproval: true }],
      runner: { kind: 'local-only' },
      requiredSecrets: []
    })
    expect((await run('create', 'Ship \u001b[2Jit', '--workflow', 'reviewed')).code).toBe(1)
    await run('create', 'Ship it', '--workflow', 'reviewed')
    // Rows stored before control characters were refused must still print safely.
    await engine.db.query('update tickets set title = $1', ['Ship \u001b[2Jit'])
    expect((await run('list')).text).toBe('#1  open, waiting for Launch  p0  Ship [2Jit')
    await run('create', 'Drop it')
    expect((await run('move', '2', 'cancelled')).text).toBe('#2  cancelled  p0  Drop it')
    await run('create', 'Done by hand')
    expect((await run('move', '3', 'done')).text).toBe('#3  done  p0  Done by hand')
    engine.dispatcher.start()

    expect((await run('launch', '1', '--follow')).text).toContain('#1  needs-approval')
    vi.stubEnv('QUIBO_ENGINE_TOKEN', agent)
    expect((await run('approve', '1')).code).toBe(1)
    vi.stubEnv('QUIBO_ENGINE_TOKEN', person)
    expect((await run('approve', '1')).code).toBe(0)
    await run('comment', '1', 'Shipped as planned')
    const followed = await run('follow', '1')
    expect(followed.text).toContain('Shipped as planned')
    expect(followed.code).toBe(0)
    expect(followed.text).toContain('#1  done')

    expect((await run('launch', '1')).text).toContain('--reopen --reason')
    expect((await run('launch', '1', '--reopen')).code).toBe(1)
    const relaunched = await run('launch', '1', '--reopen', '--reason', 'Again')
    expect(relaunched).toEqual({ code: 0, text: '#1  needs-approval  p0  Ship [2Jit' })
  })
})
