import { randomBytes } from 'node:crypto'
import { Client } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext } from '../contracts'
import { redeemInvite } from '../service/redeem-invite'
import { createEventStore, createMemberService } from '../tickets'
import { createDatabase } from '.'
import { createTemporaryDatabase, type TemporaryDatabase } from './__fixtures__/temporary-database'

const REFUSED = { code: '42501' }
const BAD_CODE = { message: 'invite code is wrong, expired or already used' }
const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

describe.skipIf(!process.env[TEST_DSN_ENV])('teammate invite codes', () => {
  const opened: EngineContext[] = []
  const logins: string[] = []
  let admin: TemporaryDatabase
  let central: EngineContext

  function open(dsn: string): EngineContext {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: members read only these
    const context = {
      db: createDatabase({ config: { dsn } }),
      // ast-grep-ignore: test-no-wall-clock -- invite expiry is judged by the database clock
      clock: { now: () => new Date() }
    } as EngineContext
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    opened.push(context)
    return context
  }

  async function invite(id: string): Promise<{ login: string; code: string; dsn: string }> {
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ($1, $1, 'member')`, [id])
    const made = await central.members.createLogin(owner, id, { inviteHours: 1 })
    logins.push(made.login)
    const url = new URL(admin.dsn)
    url.username = made.login
    url.password = made.password
    return { login: made.login, code: made.password, dsn: url.toString() }
  }

  const redeem = (context: EngineContext, code: string) =>
    context.db.query('SELECT quibo_redeem_invite($1, $2)', [
      code,
      randomBytes(24).toString('base64url')
    ])
  const whoami = async (context: EngineContext) =>
    (await context.db.query<{ id: string | null }>('SELECT quibo_current_member() AS id'))[0]!.id

  beforeAll(async () => {
    admin = await createTemporaryDatabase()
    central = open(admin.dsn)
    await central.db.migrate()
    await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
  })

  afterAll(async () => {
    await Promise.all(opened.map((context) => context.db.close()))
    await admin.drop()
    const client = new Client({ connectionString: process.env[TEST_DSN_ENV] })
    await client.connect()
    for (const login of logins) {
      await client.query(`DROP ROLE IF EXISTS ${login}`)
    }
    await client.end()
  })

  it('gives nothing until redeemed, and redeems only once', async () => {
    const { code, dsn } = await invite('ada')
    const pending = open(dsn)
    expect(await whoami(pending)).toBeNull()
    expect(await pending.db.query('SELECT id FROM members')).toEqual([])
    await expect(
      pending.db.query(`INSERT INTO projects (id, name) VALUES ('x', 'X')`)
    ).rejects.toMatchObject(REFUSED)
    await expect(
      pending.db.query(`SELECT quibo_create_invite('ada', 'x', interval '1 hour')`)
    ).rejects.toMatchObject(REFUSED)
    await expect(redeem(pending, 'not-the-code')).rejects.toMatchObject(BAD_CODE)

    const saved: string[] = []
    const joined = await redeemInvite(dsn, (next) => saved.push(next))
    expect(saved).toEqual([joined])
    expect(joined).not.toBe(dsn)
    const member = open(joined)
    expect(await whoami(member)).toBe('ada')
    await expect(
      member.db.query(`SELECT quibo_create_invite('owner', 'x', interval '1 hour')`)
    ).rejects.toMatchObject(REFUSED)
    await expect(redeem(open(joined), code)).rejects.toMatchObject(BAD_CODE)
    expect(await redeemInvite(joined, (next) => saved.push(next))).toBe(joined)
    expect(saved).toHaveLength(1)
  })

  it('refuses an expired code', async () => {
    const { login, code, dsn } = await invite('bo')
    await central.db.query(
      `UPDATE member_logins SET invite_expires_at = now() - interval '1 second' WHERE login = $1`,
      [login]
    )
    const pending = open(dsn)
    await expect(redeem(pending, code)).rejects.toMatchObject(BAD_CODE)
    expect(await whoami(pending)).toBeNull()
  })

  it('cannot be redeemed with another member code', async () => {
    const cy = await invite('cy')
    const di = await invite('di')
    await expect(redeem(open(cy.dsn), di.code)).rejects.toMatchObject(BAD_CODE)
    expect(await whoami(open(di.dsn))).toBeNull()
  })
})
