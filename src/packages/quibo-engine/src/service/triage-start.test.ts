import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { expect, it } from 'vitest'
import { TEST_DSN_ENV } from '../contracts'
import { createTemporaryDatabase } from '../db/__fixtures__/temporary-database'
import { createEngine } from '../engine'
import { ENV_KEYS, readEnvFile, writeEnvFile } from './env-file'
import { runService } from './run-service'

it.skipIf(!process.env[TEST_DSN_ENV])(
  'triages with the machine the service registers at start, and never restarts a run that waits for a person',
  async () => {
    const database = await createTemporaryDatabase()
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quibo-triage-start-'))
    const envFile = path.join(directory, 'engine.env')
    writeEnvFile(envFile, {
      [ENV_KEYS.dsn]: database.dsn,
      [ENV_KEYS.host]: '127.0.0.1',
      [ENV_KEYS.port]: '0',
      [ENV_KEYS.runner]: 'fake',
      [ENV_KEYS.options]: JSON.stringify({
        dispatcher: { intervalMs: 500, minFreeDiskBytes: 0, minFreeMemoryBytes: 0 },
        fakeRunner: {
          tickets: {
            1: { outcome: 'crash', message: 'ENOSPC' },
            2: { outcome: 'blocked', message: 'Allow Bash: rm -rf build?' }
          }
        },
        triage: {
          fake: { action: 'retry', diagnosis: 'The disk filled', fix: 'Clean first' },
          fakeCost: 0.25
        }
      })
    })
    const client = createEngine({
      dsn: database.dsn,
      host: '127.0.0.1',
      port: 0,
      runner: 'fake',
      options: {}
    })
    let service = await runService({ envFile })
    try {
      const { machineId } = service
      // The first start turns run agents off, so agents run from the second one.
      await service.stop()
      const actor = (await client.authenticator.authenticate(
        readEnvFile(envFile).QUIBO_ENGINE_TOKEN
      ))!
      await client.machines.setRunAgents(actor, machineId, true)
      await client.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
      const crashes = await client.tickets.create(actor, { projectId: 'p', title: 'Crashes' })
      const asks = await client.tickets.create(actor, { projectId: 'p', title: 'Asks' })
      const steps = async (ticketId: string) =>
        (await client.tickets.history(actor, ticketId))
          .filter(({ type }) => type.startsWith('triage.') || type === 'claim.claimed')
          .map(({ type, data }) => [type, data.reason ?? data.action ?? null])

      service = await runService({ envFile })
      await expect
        .poll(async () => (await steps(asks.id)).at(-1)?.[0], { timeout: 15_000 })
        .toMatch(/^triage\.(lead|refused)$/)
      await expect
        .poll(async () => (await steps(crashes.id)).at(-1)?.[0], { timeout: 15_000 })
        .toMatch(/^triage\.(lead|refused)$/)

      expect(await steps(crashes.id)).toEqual([
        ['claim.claimed', null],
        ['triage.started', 'ENOSPC'],
        ['triage.finished', 'retry'],
        ['claim.claimed', null],
        ['triage.lead', null]
      ])
      expect(await steps(asks.id)).toEqual([
        ['claim.claimed', null],
        ['triage.started', 'Allow Bash: rm -rf build?'],
        ['triage.finished', 'diagnose'],
        ['triage.lead', null]
      ])
      expect((await client.tickets.get(actor, asks.id)).status).toBe('needs-owner')
      const spend = await client.budget.spend(actor, { kind: 'machine', id: machineId })
      // The fake runs themselves cost nothing.
      expect(spend.map(({ amount }) => amount).filter(Boolean)).toEqual([0.25, 0.25])
    } finally {
      await service.stop()
      await client.db.close()
      await database.drop()
      fs.rmSync(directory, { recursive: true, force: true })
    }
  }
)
