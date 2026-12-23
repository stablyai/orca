import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { runCli } from '../cli'
import { createEngineClient } from '../client'
import { TEST_DSN_ENV, type Actor, type EngineClient } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEngine, type Engine } from '../engine'
import { createMcpServer } from '../mcp/server'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const WAIT = { timeout: 15_000, interval: 50 }
const toolReply = z.object({ content: z.array(z.object({ text: z.string() })).length(1) })

describe.skipIf(!process.env[TEST_DSN_ENV])('creating a ticket never starts it', () => {
  let temp: TemporaryDatabase
  let engine: Engine
  let client: EngineClient
  let mcp: Client
  let output: string[] = []

  beforeEach(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents, last_seen_at)
       VALUES ('one', 'owner', 'one', 'computer', true, now())`
    )
    engine = createEngine({
      dsn: temp.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {
        dispatcher: {
          machineId: 'one',
          intervalMs: 20,
          minFreeDiskBytes: 0,
          minFreeMemoryBytes: 0
        },
        fakeRunner: { default: { outcome: 'done' } }
      }
    })
    const { url } = await engine.start()
    const { token } = await engine.machines.issueToken(owner, 'one')
    vi.stubEnv('QUIBO_ENGINE_URL', url)
    vi.stubEnv('QUIBO_ENGINE_TOKEN', token)
    const capture = (line: unknown): void => void output.push(String(line))
    vi.spyOn(console, 'log').mockImplementation(capture)
    vi.spyOn(console, 'error').mockImplementation(capture)
    client = createEngineClient({ url, token, version: '1.0.0' })
    await client.connect()
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await createMcpServer(client, { audit: () => {} }).connect(serverSide)
    mcp = new Client({ name: 'test', version: '1' })
    await mcp.connect(clientSide)
  })

  afterEach(async () => {
    await mcp.close()
    client.close()
    await engine.stop()
    await temp.drop()
    vi.restoreAllMocks()
    vi.unstubAllEnvs()
  })

  const cli = async (...argv: string[]) => {
    output = []
    const code = await runCli(argv)
    return { code, text: output.join('\n') }
  }
  const tool = async (name: string, args: Record<string, unknown>) =>
    JSON.parse(toolReply.parse(await mcp.callTool({ name, arguments: args })).content[0].text)
  const stored = async (title: string) =>
    (
      await temp.db.query<{
        id: string
        number: number
        status: string
        claim_number: number
        awaiting_launch: boolean
      }>('SELECT * FROM tickets WHERE title = $1', [title])
    )[0]
  const finishes = (title: string) =>
    expect.poll(async () => (await stored(title)).status, WAIT).toBe('done')

  const surfaces = {
    service: {
      create: (title: string) => engine.tickets.create(owner, { projectId: 'p', title }),
      launch: async (title: string) => engine.dispatcher.launch(owner, (await stored(title)).id)
    },
    CLI: {
      create: (title: string) => cli('create', title),
      launch: async (title: string) => cli('launch', String((await stored(title)).number))
    },
    MCP: {
      create: (title: string) => tool('ticket_create', { projectId: 'p', title }),
      launch: async (title: string) => tool('ticket_launch', { ticketId: (await stored(title)).id })
    }
  }

  it.each(Object.entries(surfaces))('through the %s', async (_name, surface) => {
    await surface.create('new')
    // One from before the hold still starts by itself, so the queue was worked through.
    await temp.db.query(`INSERT INTO tickets (id, project_id, title) VALUES ('old', 'p', 'old')`)
    await finishes('old')
    expect(await stored('new')).toMatchObject({ claim_number: 0, awaiting_launch: true })
    await surface.launch('new')
    await finishes('new')

    await engine.autoStart.set(owner, true)
    await surface.create('with Auto-start')
    await finishes('with Auto-start')
  })

  it('unless the caller also asks to launch it', async () => {
    expect((await cli('create', 'by CLI', '--launch')).code).toBe(0)
    const made = await tool('ticket_create', { projectId: 'p', title: 'by MCP', launch: true })
    expect(made).toMatchObject({ title: 'by MCP', awaitingLaunch: false })
    expect(made).not.toHaveProperty('launchRefused')
    await finishes('by CLI')
    await finishes('by MCP')
  })

  it('keeps the ticket, held, when that launch is refused', async () => {
    await engine.dispatcher.stop()
    const refused = await cli('create', 'by CLI', '--launch')
    expect(refused.code).toBe(1)
    expect(refused.text).toContain('waiting for Launch')
    expect(refused.text).toContain('The engine is stopping')
    expect(await tool('ticket_create', { projectId: 'p', title: 'by MCP', launch: true })).toEqual(
      expect.objectContaining({ title: 'by MCP', awaitingLaunch: true, launchRefused: 'invalid' })
    )
    for (const title of ['by CLI', 'by MCP']) {
      expect(await stored(title)).toMatchObject({ status: 'open', awaiting_launch: true })
    }
  })
})
