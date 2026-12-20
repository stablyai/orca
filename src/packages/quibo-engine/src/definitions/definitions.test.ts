import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext, type Role } from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { linkLocalDatabase, syncDatabases } from '../sync'
import { createEventStore, createMemberService } from '../tickets'
import { createDefinitionService } from '.'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const actor = (memberId: string, role: Role): Actor => ({ ...owner, memberId, role })
const agent = (description: string): string => `---\ndescription: ${description}\n---\nBody\n`

function services(dsn: string): EngineContext {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these services read only db and clock
  const context = {
    db: createDatabase({ config: { dsn } }),
    // ast-grep-ignore: test-no-wall-clock -- rows only record when they changed
    clock: { now: () => new Date() }
  } as EngineContext
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  context.definitions = createDefinitionService(context)
  return context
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

describe.skipIf(!process.env[TEST_DSN_ENV])('organisation definitions', () => {
  const temps: TemporaryDatabase[] = []
  const opened: EngineContext[] = []
  const logins: string[] = []
  const orgOwner = `quibo_orgowner_${randomBytes(6).toString('hex')}`
  let central: EngineContext
  let local: EngineContext
  let member: EngineContext
  let admin: EngineContext

  const open = (dsn: string): EngineContext => {
    const context = services(dsn)
    opened.push(context)
    return context
  }
  const as = (dsn: string, user: string, password: string): EngineContext => {
    const url = new URL(dsn)
    url.username = user
    url.password = password
    return open(url.toString())
  }

  beforeAll(async () => {
    await run(
      process.env[TEST_DSN_ENV]!,
      `CREATE ROLE ${orgOwner} LOGIN CREATEROLE PASSWORD 'synthetic-owner'`
    )
    for (let i = 0; i < 2; i += 1) {
      temps.push(await createTemporaryDatabase())
    }
    const [first, second] = temps as [TemporaryDatabase, TemporaryDatabase]
    await first.db.query(
      `ALTER DATABASE ${new URL(first.dsn).pathname.slice(1)} OWNER TO ${orgOwner}`
    )
    central = as(first.dsn, orgOwner, 'synthetic-owner')
    local = open(second.dsn)
    await central.db.migrate()
    await local.db.migrate()
    await central.db.query(`INSERT INTO members (id, name, role) VALUES
      ('owner', 'O', 'owner'), ('admin', 'A', 'admin'), ('member', 'M', 'member')`)
    for (const id of ['admin', 'member']) {
      const { login, password } = await central.members.createLogin(owner, id)
      logins.push(login)
      const context = as(first.dsn, login, password)
      if (id === 'admin') {
        admin = context
      } else {
        member = context
      }
    }
    await linkLocalDatabase(local.db, central.db)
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

  it('lets only owners and admins change definitions, in the service and in the database', async () => {
    const input = { kind: 'agent', name: 'reviewer', content: agent('Reviews') } as const
    await admin.definitions.save(actor('admin', 'admin'), input)
    await expect(
      member.definitions.save(actor('member', 'member'), { ...input, name: 'other' })
    ).rejects.toMatchObject({ code: 'forbidden' })
    await expect(
      admin.definitions.save({ ...owner, kind: 'agent' }, { ...input, name: 'other' })
    ).rejects.toMatchObject({ code: 'forbidden' })
    expect(await member.definitions.list(actor('member', 'member'))).toMatchObject([
      { name: 'reviewer', description: 'Reviews', version: 1 }
    ])
    await expect(
      member.db.query(
        `INSERT INTO definitions (kind, name, content, updated_at) VALUES ('skill', 'x', 'x', now())`
      )
    ).rejects.toMatchObject({ code: '42501' })
    expect(await member.db.query('UPDATE definitions SET disabled = true RETURNING name')).toEqual(
      []
    )
  })

  it('refuses secrets, a name in use and a save over a newer version', async () => {
    const editor = actor('admin', 'admin')
    const input = { kind: 'agent', name: 'reviewer', content: agent('Again') } as const
    await expect(
      admin.definitions.save(editor, {
        ...input,
        name: 'leaky',
        content: agent('ghp_abcdefghijklmnopqrstuvwxyz0123456789')
      })
    ).rejects.toMatchObject({ code: 'invalid' })
    await expect(admin.definitions.save(editor, input)).rejects.toMatchObject({ code: 'invalid' })
    await admin.definitions.save(editor, { ...input, version: 1 })
    await expect(admin.definitions.save(editor, { ...input, version: 1 })).rejects.toMatchObject({
      code: 'stale-version'
    })
  })

  it('copies definitions to a local database, which refuses its own changes', async () => {
    const editor = actor('admin', 'admin')
    await syncDatabases(local.db, central.db)
    await admin.definitions.setDisabled(editor, 'agent', 'reviewer', true)
    await syncDatabases(local.db, central.db)
    expect(await local.definitions.get(owner, 'agent', 'reviewer')).toMatchObject({
      disabled: true,
      version: 2,
      content: agent('Again')
    })
    await expect(local.definitions.setDisabled(owner, 'agent', 'reviewer', false)).rejects.toThrow()
  })
})
