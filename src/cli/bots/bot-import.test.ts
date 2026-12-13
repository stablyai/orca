import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { HandlerContext } from '../dispatch/dispatch'
import { BOT_IMPORT_HANDLERS } from './bot-import'

let dir: string

const PLAN = {
  app: 'OpenClaw',
  name: 'Molty',
  items: [{ group: 'comes', what: 'Who Molty is', why: 'Its soul file.' }]
}

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'orca-bot-import-'))
  vi.stubEnv('ORCA_AGENT_SESSION_ID', 'session-1')
})

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  await rm(dir, { recursive: true, force: true })
})

it.each([
  ['UTF-8', Buffer.from(`\uFEFF${JSON.stringify(PLAN)}`)],
  ['UTF-16LE', Buffer.from(`\uFEFF${JSON.stringify(PLAN)}`, 'utf16le')]
])('reads a plan card file saved as %s with a BOM', async (_encoding, bytes) => {
  const path = join(dir, 'plan.json')
  await writeFile(path, bytes)
  const call = vi.fn().mockResolvedValue({ result: { message: 'ok' } })
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)

  await BOT_IMPORT_HANDLERS['bot import plan']({
    flags: new Map([['file', path]]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: dir,
    json: true
  })

  expect(call).toHaveBeenCalledWith('bots.import.plan', {
    callerSessionId: 'session-1',
    plan: PLAN
  })
})

it("reads a relative plan card file from the caller's directory, not the CLI process's", async () => {
  await writeFile(join(dir, 'plan.json'), JSON.stringify(PLAN))
  const call = vi.fn().mockResolvedValue({ result: { message: 'ok' } })
  vi.spyOn(process.stdout, 'write').mockReturnValue(true)

  await BOT_IMPORT_HANDLERS['bot import plan']({
    flags: new Map([['file', 'plan.json']]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler only calls client.call.
    client: { call } as unknown as HandlerContext['client'],
    cwd: dir,
    json: true
  })

  expect(call).toHaveBeenCalledWith('bots.import.plan', {
    callerSessionId: 'session-1',
    plan: PLAN
  })
})

it('reads a bot file that Windows PowerShell saved as UTF-16', async () => {
  const path = join(dir, 'SOUL.md')
  await writeFile(path, Buffer.from('\uFEFFBe kind.\n', 'utf16le'))
  const write = vi.spyOn(process.stdout, 'write').mockReturnValue(true)

  await BOT_IMPORT_HANDLERS['bot import read']({
    flags: new Map([['path', path]]),
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler never calls the client.
    client: { call: vi.fn() } as unknown as HandlerContext['client'],
    cwd: dir,
    json: true
  })

  expect(write).toHaveBeenCalledWith('Be kind.\n\n')
})
