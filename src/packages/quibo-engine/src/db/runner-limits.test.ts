import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type EngineContext, type Role } from '../contracts'
import { createClaimService } from '../claims'
import { createDispatcher } from '../dispatcher'
import { createRecovery } from '../recovery'
import { createEventStore, createMemberService, createTicketService } from '../tickets'
import { createDatabase } from '.'
import {
  createTemporaryDatabase,
  type TemporaryDatabase,
  startNewTickets
} from './__fixtures__/temporary-database'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }
const actor = (memberId: string, role: Role, machineId: string): Actor => ({
  kind: 'machine',
  memberId,
  machineId,
  role
})
const runner = actor('runner', 'cloud-runner', 'rm')

describe.skipIf(!process.env[TEST_DSN_ENV])('what a role may not reach through the engine', () => {
  let temp: TemporaryDatabase
  let context: EngineContext
  let login: string
  let asRunner: ReturnType<typeof createDatabase>
  let ticketId: string

  beforeAll(async () => {
    temp = await createTemporaryDatabase()
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these are read before refusal
    context = {
      db: temp.db,
      // ast-grep-ignore: test-no-wall-clock -- lease expiry is also judged by the database clock
      clock: { now: () => new Date() },
      config: { options: { dispatcher: { machineId: 'host' } } }
    } as unknown as EngineContext
    context.events = createEventStore(context)
    context.members = createMemberService(context)
    context.tickets = createTicketService(context)
    await temp.db.migrate()
    await startNewTickets(temp.db)
    await temp.db.query(
      `INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner'),
       ('member', 'M', 'member'), ('runner', 'R', 'cloud-runner')`
    )
    await temp.db.query(
      `INSERT INTO machines (id, owner_id, name, kind, run_agents)
       VALUES ('rm', 'runner', 'R', 'cloud', true), ('om', 'owner', 'O', 'computer', false)`
    )
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    ticketId = (await context.tickets.create(owner, { projectId: 'p', title: 'T' })).id
    await temp.db.query(
      `INSERT INTO claims (ticket_id, machine_id, lease_id, claim_number, expires_at)
       VALUES ($1, 'rm', 'lease', 1, now() + interval '1 hour')`,
      [ticketId]
    )
    const created = await context.members.createLogin(owner, 'runner')
    login = created.login
    const dsn = new URL(temp.dsn)
    dsn.username = created.login
    dsn.password = created.password
    asRunner = createDatabase({ config: { dsn: dsn.toString() } })
  })

  afterAll(async () => {
    await asRunner?.close()
    await temp?.drop()
    const admin = createDatabase({ config: { dsn: process.env[TEST_DSN_ENV]! } })
    await admin.query(`DROP ROLE IF EXISTS ${login}`)
    await admin.close()
  })

  it('keeps a cloud runner from deleting the ticket it holds', async () => {
    await expect(createRecovery(context).remove(runner, ticketId)).rejects.toMatchObject({
      code: 'forbidden'
    })
    const append = (type: string) =>
      asRunner.transaction((tx) =>
        context.events.append(tx, { ticketId, author: runner, type, data: {} })
      )
    await expect(append('ticket.deleted')).rejects.toMatchObject({ code: '42501' })
    // Its own status reports still go through.
    await expect(append('ticket.reported')).resolves.toBeDefined()
  })

  it('keeps a cloud runner from launching on another engine', async () => {
    await expect(createDispatcher(context).launch(runner, ticketId)).rejects.toMatchObject({
      code: 'forbidden'
    })
  })

  it("keeps a member from claiming as someone else's machine", async () => {
    const claims = createClaimService(context)
    await expect(
      claims.claim(actor('member', 'member', 'om'), ticketId, 'om')
    ).rejects.toMatchObject({ code: 'forbidden' })
  })
})
