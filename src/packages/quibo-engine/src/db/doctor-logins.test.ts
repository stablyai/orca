import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext, type Role } from '../contracts'
import { createDoctorSettings } from '../doctor/settings'
import { createEventStore, createMemberService } from '../tickets'
import { createDatabase } from '.'
import { createTemporaryDatabase, type TemporaryDatabase } from './__fixtures__/temporary-database'

const actor = (memberId: string, role: Role, kind: Actor['kind'] = 'person'): Actor => ({
  kind,
  memberId,
  machineId: null,
  role
})
const owner = actor('owner', 'owner')
const cap = { maxConcurrent: 3, maxPerWindow: 12, windowMinutes: 30 }

function services(dsn: string): EngineContext {
  const partial = { config: { dsn, options: {} }, clock: { now: () => new Date(0) } }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: these services read only db, config and clock
  const context = partial as unknown as EngineContext
  context.db = createDatabase(context)
  context.events = createEventStore(context)
  context.members = createMemberService(context)
  context.doctor = createDoctorSettings(context)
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

describe.skipIf(!process.env[TEST_DSN_ENV])("who may change the doctor's cap", () => {
  const orgOwner = `quibo_orgowner_${randomBytes(6).toString('hex')}`
  const opened: EngineContext[] = []
  const logins = new Map<string, EngineContext>()
  const roles: string[] = []
  let temp: TemporaryDatabase
  let central: EngineContext

  const open = (user: string, password: string): EngineContext => {
    const url = new URL(temp.dsn)
    url.username = user
    url.password = password
    const context = services(url.toString())
    opened.push(context)
    return context
  }

  beforeAll(async () => {
    await run(
      process.env[TEST_DSN_ENV]!,
      `CREATE ROLE ${orgOwner} LOGIN CREATEROLE PASSWORD 'synthetic-owner'`
    )
    temp = await createTemporaryDatabase()
    await temp.db.query(
      `ALTER DATABASE ${new URL(temp.dsn).pathname.slice(1)} OWNER TO ${orgOwner}`
    )
    central = open(orgOwner, 'synthetic-owner')
    await central.db.migrate()
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
    for (const id of ['admin', 'member', 'viewer', 'cloud-runner']) {
      await central.db.query('INSERT INTO members (id, name, role) VALUES ($1, $1, $1)', [id])
      const { login, password } = await central.members.createLogin(owner, id)
      roles.push(login)
      logins.set(id, open(login, password))
    }
  })

  afterAll(async () => {
    await Promise.all(opened.map((context) => context.db.close()))
    await temp.drop()
    for (const role of [...roles, orgOwner]) {
      await run(process.env[TEST_DSN_ENV]!, `DROP ROLE IF EXISTS ${role}`)
    }
  })

  it('lets owners and admins change it, and the database refuses everyone else', async () => {
    await logins.get('admin')!.doctor.setLimits(actor('admin', 'admin'), cap)

    for (const id of ['member', 'viewer', 'cloud-runner']) {
      // Claiming to be the owner gets past the service, not past the login.
      await expect(
        logins.get(id)!.doctor.setLimits(owner, { ...cap, maxConcurrent: 99 })
      ).rejects.toMatchObject({ code: '42501' })
    }
    for (const who of [actor('member', 'member'), actor('owner', 'owner', 'agent')]) {
      await expect(central.doctor.setLimits(who, cap)).rejects.toMatchObject({
        code: 'forbidden'
      })
    }

    await expect(logins.get('viewer')!.doctor.limits(actor('viewer', 'viewer'))).resolves.toEqual(
      cap
    )
  })
})
