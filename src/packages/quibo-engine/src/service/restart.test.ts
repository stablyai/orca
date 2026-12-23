import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { TEST_DSN_ENV } from '../contracts'
import { createTemporaryDatabase, startNewTickets } from '../db/__fixtures__/temporary-database'
import { createEngine } from '../engine'
import { ENV_KEYS, readEnvFile, writeEnvFile } from './env-file'
import { runService } from './run-service'
import { stateFileFor } from './paths'
import { readServiceState } from './service-state'
import { createShutdown } from './shutdown'

describe.skipIf(!process.env[TEST_DSN_ENV])('service restart', () => {
  it('keeps tickets, claims and the machine across a shutdown and restart', async () => {
    const database = await createTemporaryDatabase()
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quibo-restart-'))
    const envFile = path.join(directory, 'engine.env')
    writeEnvFile(envFile, {
      [ENV_KEYS.dsn]: database.dsn,
      [ENV_KEYS.host]: '127.0.0.1',
      [ENV_KEYS.port]: '0',
      [ENV_KEYS.runner]: 'fake'
    })
    const engine = createEngine({
      dsn: database.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {}
    })
    const exits: number[] = []
    const shutdownOf = (stop: () => Promise<void>) =>
      createShutdown(stop, { graceMs: 10_000, exit: (code) => exits.push(code), log: () => {} })
    try {
      const first = await runService({ envFile })
      const machineId = first.machineId
      const stopFirst = shutdownOf(() => first.stop())
      await Promise.all([stopFirst(), stopFirst()])
      expect(exits).toEqual([0])

      const { QUIBO_ENGINE_TOKEN: token } = readEnvFile(envFile)
      const actor = (await engine.authenticator.authenticate(token))!
      await engine.machines.setRunAgents(actor, machineId, true)
      await engine.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
      await startNewTickets(engine.db)
      const ticket = await engine.tickets.create(actor, { projectId: 'p', title: 'Survives' })
      await engine.claims.claim({ ...actor, kind: 'engine' }, ticket.id, machineId)
      const claimsBefore = await engine.db.query(
        `SELECT ticket_id, machine_id, lease_id, claim_number FROM claims ORDER BY ticket_id`
      )
      const machinesBefore = await engine.machines.list(actor)

      const second = await runService({ envFile })
      expect(second.machineId).toBe(machineId)
      expect(readServiceState(stateFileFor(envFile)).machineId).toBe(machineId)
      expect(readEnvFile(envFile).QUIBO_ENGINE_TOKEN).toBe(token)
      expect(await engine.tickets.get(actor, ticket.id)).toMatchObject({ title: 'Survives' })
      expect(
        await engine.db.query(
          `SELECT ticket_id, machine_id, lease_id, claim_number FROM claims ORDER BY ticket_id`
        )
      ).toEqual(claimsBefore)
      expect(await engine.machines.list(actor)).toEqual(machinesBefore)

      await shutdownOf(() => second.stop())()
      expect(exits).toEqual([0, 0])
    } finally {
      await engine.db.close()
      await database.drop()
      fs.rmSync(directory, { recursive: true, force: true })
    }
  })
})
