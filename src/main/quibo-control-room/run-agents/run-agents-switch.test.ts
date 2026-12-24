import { mkdtemp, rm } from 'node:fs/promises'
import { createServer, type Server } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type * as RunAgentsSwitch from './run-agents-switch'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'

const RIGHT = 'right-example-word'
const WRONG = 'wrong-example-word'

const fake = vi.hoisted(() => {
  const checks: { args: string[]; input: string }[] = []
  return { root: '', engineUrl: '', checks }
})
vi.mock('../../orca-profiles/profile-storage-paths', () => ({
  getProfileUserDataPath: () => fake.root
}))
vi.mock('../control-room-service', () => ({
  resolveOrg: async () => ({ name: 'Acme', engineUrl: fake.engineUrl, engineTokenFile: 'token' }),
  friendlyEngineError: String
}))
vi.mock('../org-registry', () => ({ readOrgEngineToken: async () => 'token' }))
vi.mock('../organisation-secrets/secret-sealing', () => ({
  CannotSealError: class extends Error {},
  canSealSecrets: () => true,
  sealSecret: async (_scope: unknown, value: string) => value,
  openSecret: async (_scope: unknown, sealed: string) => sealed
}))
// Stands in for the system's user directory.
vi.mock('@orca/process-host', () => ({
  runProcess: async (spec: { args: string[]; input: string }) => {
    fake.checks.push(spec)
    const known = JSON.parse(spec.input).password === 'right-example-word'
    return { code: 0, stdout: known ? 'confirmed\n' : 'refused\n', stderr: '' }
  }
}))

let getQuiboRunAgents: typeof RunAgentsSwitch.getQuiboRunAgents
let setQuiboRunAgents: typeof RunAgentsSwitch.setQuiboRunAgents
let engine: Server
let runAgents = false
let changes: { method: string; args: unknown[] }[] = []

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.stubGlobal('process', Object.create(process, { platform: { value: 'darwin' } }))
  // The wait after wrong passwords lives in the module.
  vi.resetModules()
  ;({ getQuiboRunAgents, setQuiboRunAgents } = await import('./run-agents-switch'))
  runAgents = false
  changes = []
  fake.checks = []
  fake.root = await mkdtemp(join(tmpdir(), 'quibo-run-agents-'))
  engine = createServer((req, res) => {
    let raw = ''
    req.on('data', (chunk) => (raw += chunk))
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json')
      if (req.url === '/connect') {
        // Like the engine: with agents on, this computer no longer speaks for a person.
        const actor = { kind: runAgents ? 'machine' : 'person', machineId: 'm1', name: 'Mac' }
        res.end(JSON.stringify({ actor }))
        return
      }
      const { method, args } = JSON.parse(raw)
      if (method.startsWith('machines.set')) {
        changes.push({ method, args })
      }
      if (method === 'machines.setRunAgents') {
        runAgents = args[1]
      }
      const lists: Record<string, unknown> = {
        'machines.list': [{ id: 'm1', name: 'Mac', runAgents }],
        'claims.list': []
      }
      res.end(JSON.stringify({ result: lists[method] ?? null }))
    })
  })
  await new Promise<void>((resolve) => engine.listen(0, '127.0.0.1', resolve))
  const address = engine.address()
  fake.engineUrl = `http://127.0.0.1:${address && typeof address !== 'string' ? address.port : 0}`
})

afterEach(async () => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  engine.close()
  await rm(fake.root, { recursive: true, force: true })
})

it('needs the password for on and for off, and keeps the order of the owner key', async () => {
  expect(await getQuiboRunAgents('Acme')).toMatchObject({ enabled: false })

  expect(await setQuiboRunAgents('Acme', true, WRONG)).toMatchObject({
    enabled: false,
    problem: expect.stringContaining('not the password')
  })
  expect(changes).toEqual([])

  expect(await setQuiboRunAgents('Acme', true, RIGHT)).toMatchObject({ enabled: true })
  expect(changes).toEqual([
    { method: 'machines.setOwnerKey', args: ['m1', expect.any(String)] },
    { method: 'machines.setRunAgents', args: ['m1', true] }
  ])

  changes = []
  expect(await setQuiboRunAgents('Acme', false, WRONG)).toMatchObject({
    enabled: true,
    problem: expect.stringContaining('not the password')
  })
  expect(changes).toEqual([])

  expect(await setQuiboRunAgents('Acme', false, RIGHT)).toMatchObject({ enabled: false })
  const proof = { issuedAt: expect.any(String), signature: expect.any(String) }
  expect(changes).toEqual([{ method: 'machines.setRunAgents', args: ['m1', false, proof] }])
})

it('makes wrong passwords wait longer and longer, even when the next one is right', async () => {
  for (let tries = 0; tries < 3; tries += 1) {
    await setQuiboRunAgents('Acme', true, WRONG)
  }
  const checked = fake.checks.length
  const tooMany = { enabled: false, problem: expect.stringContaining('Too many wrong passwords') }
  expect(await setQuiboRunAgents('Acme', true, RIGHT)).toMatchObject(tooMany)
  expect(fake.checks).toHaveLength(checked)

  vi.setSystemTime(Date.now() + 30_001)
  await setQuiboRunAgents('Acme', true, WRONG)
  vi.setSystemTime(Date.now() + 30_001)
  expect(await setQuiboRunAgents('Acme', true, RIGHT)).toMatchObject(tooMany)
  vi.setSystemTime(Date.now() + 30_001)
  expect(await setQuiboRunAgents('Acme', true, RIGHT)).toMatchObject({ enabled: true })
})

it('hands the password to the check only on its standard input and never logs it', async () => {
  const printed: unknown[] = []
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    vi.spyOn(console, level).mockImplementation((...line) => void printed.push(line))
  }
  const answers = [
    await setQuiboRunAgents('Acme', true, WRONG),
    await setQuiboRunAgents('Acme', true, RIGHT)
  ]
  vi.restoreAllMocks()

  expect(fake.checks).toHaveLength(2)
  const seen = JSON.stringify([printed, answers, changes, fake.checks.map(({ args }) => args)])
  expect(seen).not.toContain(WRONG)
  expect(seen).not.toContain(RIGHT)
})
