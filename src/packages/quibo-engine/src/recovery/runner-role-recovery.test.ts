import { expect, it } from 'vitest'
import type { EngineConfig, EngineContext } from '../contracts'
import { createDatabase } from '../db'
import { createTemporaryDatabase } from '../db/__fixtures__/temporary-database'
import { prepareCentralCopy } from '../service/central-copy'
import { createCentralClaimService, createCentralMemberService, syncDatabases } from '../sync'
import { createEventStore, createTicketService } from '../tickets'
import { createRecovery } from '.'

const adminDsn = process.env.QUIBO_ENGINE_TEST_DSN

it.skipIf(!adminDsn)(
  'requeues a lapsed run on a runner login, which may only write under a live claim',
  async () => {
    const central = await createTemporaryDatabase()
    const local = await createTemporaryDatabase()
    let login = ''
    let centralAsRunner: EngineContext['db'] | undefined
    let opened: EngineContext | undefined
    try {
      await central.db.migrate()
      await local.db.migrate()
      await central.db.query(`INSERT INTO members (id, name, role)
        VALUES ('owner', 'Owner', 'owner'), ('runner', 'R', 'cloud-runner')`)
      await central.db.query("INSERT INTO projects (id, name) VALUES ('p', 'P')")
      await central.db.query(`INSERT INTO tickets (id, project_id, title, status, claim_number)
        VALUES ('t', 'p', 'T', 'running', 1)`)
      await central.db.query(`INSERT INTO events (id, ticket_id, author, type, data)
        VALUES ('e', 't', '{"type":"system","name":"engine"}', 'ticket.created', '{}')`)
      await central.db.query(`INSERT INTO machines (id, owner_id, name, kind, run_agents)
        VALUES ('box', 'runner', 'box', 'cloud', true)`)
      await central.db.query(`INSERT INTO claims
        (ticket_id, machine_id, lease_id, claim_number, expires_at)
        VALUES ('t', 'box', 'l', 1, now() + interval '1 hour')`)
      const [created] = await central.db.query<{ login: string }>(
        "SELECT quibo_create_login('runner', 'synthetic') AS login"
      )
      login = created.login
      const url = new URL(central.dsn)
      url.username = login
      url.password = 'synthetic'
      const config: EngineConfig = {
        dsn: local.dsn,
        centralDsn: url.toString(),
        host: '127.0.0.1',
        port: 0,
        runner: 'orca',
        options: { dispatcher: { machineId: 'box' } }
      }
      await prepareCentralCopy(local.db, config, url.toString())
      await central.db.query("UPDATE claims SET expires_at = now() - interval '1 hour'")
      await local.db.query("UPDATE claims SET expires_at = now() - interval '1 hour'")

      const context: EngineContext = Object.assign(Object.create(null), {
        config,
        // ast-grep-ignore: test-no-wall-clock -- row policies judge leases by the database clock
        clock: { now: () => new Date() },
        // No session survived the restart.
        runner: { sessions: async () => [] },
        dispatcher: { isRunning: () => false }
      })
      opened = context
      context.db = createDatabase(context)
      context.events = createEventStore(context)
      const db = createDatabase(
        { ...context, config: { ...config, dsn: url.toString() } },
        'central'
      )
      centralAsRunner = db
      context.members = createCentralMemberService(context, db)
      context.tickets = createTicketService(context)
      context.claims = createCentralClaimService(context, db)
      const localDb = context.db
      context.refresh = async () => {
        await syncDatabases(localDb, db)
      }

      const recovery = createRecovery(context)
      await recovery.reconcile()
      await recovery.stop()
      await context.refresh()

      expect(await local.db.query('SELECT status FROM tickets')).toEqual([{ status: 'open' }])
      expect(await central.db.query('SELECT status FROM tickets')).toEqual([{ status: 'open' }])
      expect(await central.db.query('SELECT ticket_id FROM claims')).toEqual([])
      expect(
        await central.db.query(
          `SELECT type FROM events WHERE type IN ('ticket.conflict', 'claim.released')`
        )
      ).toEqual([{ type: 'claim.released' }])
    } finally {
      await opened?.db.close()
      await centralAsRunner?.close()
      await local.drop()
      if (login) {
        await central.db.query(`DROP OWNED BY ${login}`)
        await central.db.query(`DROP ROLE ${login}`)
      }
      await central.drop()
    }
  },
  30_000
)
