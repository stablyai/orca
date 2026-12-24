import { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { z } from 'zod'
import { TEST_DSN_ENV, type Actor } from '../contracts'
import { createTemporaryDatabase } from '../db/__fixtures__/temporary-database'
import { createEngine } from '../engine'
import { assertAgentToken } from './connection'
import { createMcpServer, type McpEngine } from './server'

describe.skipIf(!process.env[TEST_DSN_ENV])('mcp server', () => {
  let database: Awaited<ReturnType<typeof createTemporaryDatabase>>
  let engine: ReturnType<typeof createEngine>

  beforeAll(async () => {
    database = await createTemporaryDatabase()
    engine = createEngine({
      dsn: database.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {}
    })
    await engine.db.migrate()
  })

  afterAll(async () => {
    await engine?.db.close()
    await database?.drop()
  })

  it('offers no way to approve and returns no secrets', async () => {
    const system: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
    const owner = await engine.members.add(system, 'Owner', 'owner')
    const person: Actor = { kind: 'person', memberId: owner.id, machineId: null, role: 'owner' }
    const project = await engine.members.addProject(person, {
      name: 'demo',
      repo: 'https://bot:hunter2hunter2@example.com/demo.git',
      folder: null
    })
    const agent: Actor = { ...person, kind: 'machine' }
    const client: McpEngine = {
      tickets: {
        list: (filter) => engine.tickets.list(agent, filter),
        get: (id) => engine.tickets.get(agent, id),
        create: (ticket) => engine.tickets.create(agent, ticket),
        link: (id, sibling) => engine.tickets.link(agent, id, sibling),
        comment: (id, body) => engine.tickets.comment(agent, id, body),
        comments: (id) => engine.tickets.comments(agent, id),
        history: (id) => engine.tickets.history(agent, id)
      },
      members: {
        projects: () => engine.members.projects(agent),
        list: () => engine.members.list(agent)
      },
      budget: {
        list: () => engine.budget.list(agent)
      },
      workflows: { list: () => engine.workflows.list(agent) },
      dispatcher: { launch: (id) => engine.dispatcher.launch(agent, id) }
    }

    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair()
    await createMcpServer(client, { audit: () => {}, pollMs: 20 }).connect(serverSide)
    const mcp = new Client({ name: 'test', version: '1' })
    await mcp.connect(clientSide)
    const call = async (name: string, args: Record<string, unknown>): Promise<string> =>
      JSON.stringify((await mcp.callTool({ name, arguments: args })).content)

    expect((await mcp.listTools()).tools.map((tool) => tool.name).sort()).toEqual([
      'budgets_list',
      'members_list',
      'projects_list',
      'ticket_comment',
      'ticket_create',
      'ticket_launch',
      'ticket_link',
      'ticket_show',
      'ticket_wait',
      'tickets_list',
      'workflows_list'
    ])

    // An agent driving an owner's machine must not widen its own reach.
    for (const change of [
      () => engine.members.add(agent, 'Mallory', 'owner'),
      () => engine.members.setRole(agent, owner.id, 'viewer'),
      () => engine.members.remove(agent, owner.id),
      () => engine.budget.set(agent, { scope: { kind: 'global', id: null }, limit: 1e9, tiers: [] })
    ]) {
      await expect(change()).rejects.toMatchObject({ code: 'forbidden' })
    }
    await expect(engine.members.createLogin(agent, owner.id)).rejects.toMatchObject({
      code: 'forbidden'
    })
    expect(await engine.members.list(person)).toHaveLength(1)

    const token = `qbm_${'a'.repeat(43)}`
    const created = await mcp.callTool({
      name: 'ticket_create',
      arguments: { projectId: project.id, title: 'Rotate', body: `use ${token}` }
    })
    const [{ text }] = z.array(z.object({ text: z.string() })).parse(created.content)
    const ticketId = z.object({ id: z.string() }).parse(JSON.parse(text)).id
    await call('ticket_comment', { ticketId, body: 'password=hunter2hunter2' })

    // Agents wait here for work they handed out, so it must not return early or miss the end.
    const callTicketWait = async (after: number, seconds: number) => {
      const { content } = await mcp.callTool({
        name: 'ticket_wait',
        arguments: { tickets: [{ ticketId, after }], seconds }
      })
      const [{ text }] = z.array(z.object({ text: z.string() })).parse(content)
      return z
        .object({
          settled: z.array(
            z.object({
              status: z.string(),
              version: z.number(),
              lastComment: z.object({ body: z.string() })
            })
          ),
          working: z.array(z.object({ id: z.string() }))
        })
        .parse(JSON.parse(text))
    }
    const { version } = await engine.tickets.get(person, ticketId)
    expect(await callTicketWait(version, 0)).toMatchObject({
      settled: [],
      working: [{ id: ticketId }]
    })
    const waiting = callTicketWait(version, 30)
    await engine.tickets.comment(agent, ticketId, 'Which key?')
    await engine.tickets.update(person, ticketId, version, { status: 'needs-owner' })
    const { settled } = await waiting
    expect(settled).toMatchObject([{ status: 'needs-owner', lastComment: { body: 'Which key?' } }])
    expect((await callTicketWait(settled[0].version, 0)).settled).toEqual([])

    const output = (await call('ticket_show', { ticketId })) + (await call('projects_list', {}))
    expect(output).toContain('[redacted]')
    expect(output).not.toContain(token)
    expect(output).not.toContain('hunter2')
  })

  it('serves only the token of a machine that runs agents', async () => {
    const system: Actor = { kind: 'engine', memberId: null, machineId: null, role: 'owner' }
    const owner = await engine.members.add(system, 'Second', 'owner')
    const person: Actor = { kind: 'person', memberId: owner.id, machineId: null, role: 'owner' }
    const machine = await engine.machines.register(person, { name: 'mini', kind: 'computer' })
    const { token } = await engine.machines.issueToken(person, machine.id)
    const { url } = await engine.api.listen()
    const options = { url, token, version: '1.0.0' }
    try {
      await expect(assertAgentToken(options)).rejects.toMatchObject({ code: 'forbidden' })
      await engine.machines.setRunAgents(person, machine.id, true)
      await expect(assertAgentToken(options)).resolves.toBeUndefined()
    } finally {
      await engine.api.close()
    }
  })
})
