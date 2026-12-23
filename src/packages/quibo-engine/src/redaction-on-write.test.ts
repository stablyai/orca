import { mkdtemp, readdir, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext } from './contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from './db/__fixtures__/temporary-database'
import { createOrcaCli } from './runner/orca/orca-cli'
import { createSessionRecords } from './runner/orca/session-records'
import { linkLocalDatabase, syncDatabases } from './sync'
import { createEventStore, createMemberService, createTicketService } from './tickets'

const secret = `ghp_${'aB3'.repeat(12)}`
const said = `the token is ${secret} here`
const clean = 'the token is [redacted] here'
const owner: Actor = { kind: 'person', memberId: null, machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('what the engine stores', () => {
  const temps: TemporaryDatabase[] = []
  let context: EngineContext

  async function engine(): Promise<EngineContext> {
    const temp = await createTemporaryDatabase()
    temps.push(temp)
    await temp.db.migrate()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these services read only these
    const made = {
      db: temp.db,
      clock: { now: () => new Date('2026-01-01T00:00:00Z') }
    } as EngineContext
    made.events = createEventStore(made)
    made.members = createMemberService(made)
    made.tickets = createTicketService(made)
    return made
  }
  const stored = async ({ db }: EngineContext) => ({
    tickets: await db.query('SELECT title, body, reason FROM tickets'),
    messages: await db.query('SELECT body FROM messages'),
    events: await db.query('SELECT data FROM events')
  })
  const addTicket = async ({ members, tickets }: EngineContext, text: string) => {
    const project = await members.addProject(owner, { name: 'p', repo: null, folder: '/tmp/p' })
    return tickets.create(owner, { projectId: project.id, title: text, body: text })
  }

  beforeEach(async () => {
    context = await engine()
  })
  afterEach(async () => {
    await Promise.all(temps.splice(0).map((temp) => temp.drop()))
  })

  it('holds no secret in a ticket, a comment or an event', async () => {
    const { id } = await addTicket(context, said)
    await context.tickets.update(owner, id, 1, { reason: said })
    await context.tickets.comment(owner, id, said)
    const event = { ticketId: id, author: owner, type: 'x', data: { deep: [{ said }] } }
    await context.db.transaction((tx) => context.events.append(tx, event))
    const all = await stored(context)
    expect(all.tickets).toEqual([{ title: clean, body: clean, reason: clean }])
    expect(all.messages).toEqual([{ body: clean }])
    expect(all.events).toContainEqual({ data: { deep: [{ said: clean }] } })
    expect(JSON.stringify(all)).not.toContain(secret)
  })

  it('cleans what an engine from before redaction sends, without a false conflict', async () => {
    const local = await engine()
    const { id } = await addTicket(context, 'first')
    await linkLocalDatabase(local.db, context.db)
    await syncDatabases(local.db, context.db)
    await local.db.query(`UPDATE tickets SET title = $1, version = version + 1`, [said])
    await local.db.query(`UPDATE tickets SET title = 'last', body = $1, version = version + 1`, [
      said
    ])
    await local.db.query(
      `INSERT INTO messages (id, ticket_id, body, created_at) VALUES ('m1', $1, $2, now())`,
      [id, said]
    )
    await syncDatabases(local.db, context.db)
    const all = await stored(context)
    expect(all.tickets).toEqual([{ title: 'last', body: clean, reason: null }])
    expect(all.messages).toEqual([{ body: clean }])
    expect(JSON.stringify(all)).not.toContain(secret)
  })
})

describe('what a runner reads and keeps', () => {
  it('holds no secret in what an agent row or its session file says', async () => {
    const agent = {
      paneKey: 'k',
      state: 'idle',
      prompt: said,
      lastAssistantMessage: said,
      toolInput: said
    }
    const cli = createOrcaCli(
      'orca',
      async () => ({
        code: 0,
        stdout: JSON.stringify({
          ok: true,
          result: { worktrees: [{ worktreeId: 'w', agents: [agent] }], truncated: false }
        })
      }),
      '/tmp/user-data'
    )
    expect(JSON.stringify(await cli.agents())).not.toContain(secret)

    const folder = await mkdtemp(join(tmpdir(), 'records-'))
    await createSessionRecords(folder).write({
      id: 's',
      ticketId: 't',
      kind: 'folder',
      workspacePath: '/tmp/p',
      worktreeId: 'w',
      branch: null,
      terminalHandle: 'h',
      paneKey: null,
      result: { kind: 'done', cost: 0, summary: said }
    })
    const [name] = await readdir(folder)
    expect(JSON.parse(await readFile(join(folder, name), 'utf8')).result.summary).toBe(clean)
  })
})
