import { randomBytes } from 'node:crypto'
import { readdir, readFile } from 'node:fs/promises'
import path from 'node:path'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext, type Role } from '../contracts'
import { createGoalService } from '../goals'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createDatabase } from '.'
import { createTemporaryDatabase, type TemporaryDatabase } from './__fixtures__/temporary-database'

const REFUSED = { code: '42501' }
const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const actor = (memberId: string, role: Role): Actor => ({ ...owner, memberId, role })

function services(dsn: string): EngineContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these services read only db and clock
  const context = {
    db: createDatabase({ config: { dsn } }),
    // ast-grep-ignore: test-no-wall-clock -- a goal's deadline is compared with real time
    clock: { now: () => new Date() }
  } as EngineContext
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  context.tickets = createTicketService(context)
  context.goals = createGoalService(context)
  return context
}

async function migrateTo(context: EngineContext, version: number): Promise<void> {
  const dir = path.join(__dirname, '..', '..', 'migrations')
  const files = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort()
  await context.db.query(`CREATE TABLE schema_migrations (
    version integer PRIMARY KEY, name text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`)
  for (const [index, file] of files.slice(0, version).entries()) {
    await context.db.query(await readFile(path.join(dir, file), 'utf8'))
    await context.db.query('INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [
      index + 1,
      file
    ])
  }
}

async function run(dsn: string, sql: string): Promise<void> {
  const client = new Client({ connectionString: dsn })
  await client.connect()
  try {
    await client.query(sql)
  } finally {
    await client.end()
  }
}

describe.skipIf(!process.env[TEST_DSN_ENV])('member logins on goals', () => {
  const temps: TemporaryDatabase[] = []
  const opened: EngineContext[] = []
  const logins: string[] = []
  const orgOwner = `quibo_orgowner_${randomBytes(6).toString('hex')}`
  const credentials: Record<string, { login: string; password: string }> = {}
  let central: EngineContext
  let other: EngineContext
  let ticketId: string

  const open = (dsn: string): EngineContext => {
    const context = services(dsn)
    opened.push(context)
    return context
  }
  const as = (target: TemporaryDatabase, user: string, password: string): EngineContext => {
    const url = new URL(target.dsn)
    url.username = user
    url.password = password
    return open(url.toString())
  }
  const by = (name: string, target = temps[0]!) =>
    as(target, credentials[name]!.login, credentials[name]!.password)

  async function organization(): Promise<TemporaryDatabase> {
    const temp = await createTemporaryDatabase()
    temps.push(temp)
    await temp.db.query(
      `ALTER DATABASE ${new URL(temp.dsn).pathname.slice(1)} OWNER TO ${orgOwner}`
    )
    return temp
  }

  beforeAll(async () => {
    const url = process.env[TEST_DSN_ENV]!
    await run(url, `CREATE ROLE ${orgOwner} LOGIN CREATEROLE PASSWORD 'synthetic-owner'`)
    const first = await organization()
    const second = await organization()
    central = as(first, orgOwner, 'synthetic-owner')
    other = as(second, orgOwner, 'synthetic-owner')
    await migrateTo(central, 7)
    await other.db.migrate()
    for (const context of [central, other]) {
      await context.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    }
    for (const [id, role] of [
      ['admin', 'admin'],
      ['member', 'member'],
      ['viewer', 'viewer'],
      ['runner', 'cloud-runner']
    ] as const) {
      await central.db.query('INSERT INTO members (id, name, role) VALUES ($1, $1, $2)', [id, role])
    }
    const login = async (id: string): Promise<void> => {
      credentials[id] = await central.members.createLogin(owner, id)
      logins.push(credentials[id].login)
    }
    // admin and viewer get logins before the migration, member and runner after it.
    await login('admin')
    await login('viewer')
    await central.db.migrate()
    await login('member')
    await login('runner')
    await central.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    ticketId = (await central.tickets.create(owner, { projectId: 'p', title: 'T' })).id
  })

  afterAll(async () => {
    await Promise.all(opened.map((context) => context.db.close()))
    for (const temp of temps) {
      await temp.drop()
    }
    for (const role of [...logins, orgOwner]) {
      await run(process.env[TEST_DSN_ENV]!, `DROP ROLE IF EXISTS ${role}`)
    }
  })

  it('lets admins write, members and viewers only read, and cloud runners see nothing', async () => {
    const admin = by('admin')
    const editor = actor('admin', 'admin')
    const goal = await admin.goals.create(editor, {
      title: 'G',
      metric: 'users',
      target: 10,
      budget: 5,
      deadline: '2100-01-01T00:00:00Z'
    })
    const milestone = await admin.goals.addMilestone(editor, { goalId: goal.id, title: 'M' })
    await admin.goals.link(editor, milestone.id, ticketId)
    await admin.goals.link(editor, milestone.id, ticketId)
    await admin.goals.measure(editor, goal.id, 3)

    for (const name of ['member', 'viewer'] as const) {
      const context = by(name)
      const [seen] = await context.goals.list(actor(name, name))
      expect(seen).toMatchObject({ current: 3, milestones: [{ ticketIds: [ticketId] }] })
      await expect(
        context.db.query(
          `INSERT INTO goals (id, title, metric, target, budget, deadline, created_at)
           VALUES ('x', 'X', 'x', 1, 1, now(), now())`
        )
      ).rejects.toMatchObject(REFUSED)
      await expect(
        context.db.query(`INSERT INTO milestones (id, goal_id, title) VALUES ('x', $1, 'X')`, [
          goal.id
        ])
      ).rejects.toMatchObject(REFUSED)
      expect(await context.db.query('UPDATE goals SET budget = 999 RETURNING id')).toEqual([])
      expect(await context.db.query('DELETE FROM milestones RETURNING id')).toEqual([])
      expect(await context.db.query('DELETE FROM milestone_tickets RETURNING ticket_id')).toEqual(
        []
      )
    }

    const runner = by('runner')
    for (const table of ['goals', 'milestones', 'milestone_tickets']) {
      expect(await runner.db.query(`SELECT * FROM ${table}`)).toEqual([])
    }
  })

  it("gives a login nothing on another organization's goals", async () => {
    for (const name of ['admin', 'member']) {
      for (const table of ['goals', 'milestones', 'milestone_tickets']) {
        await expect(by(name, temps[1]!).db.query(`SELECT * FROM ${table}`)).rejects.toMatchObject(
          REFUSED
        )
      }
    }
  })
})
