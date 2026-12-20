import { randomBytes } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV } from '../contracts'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEnvironmentService } from '.'

describe.skipIf(!process.env[TEST_DSN_ENV])('what a step receives from the vault', () => {
  let temp: TemporaryDatabase

  beforeAll(async () => {
    temp = await createTemporaryDatabase()
    await temp.db.migrate()
    await temp.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
    await temp.db.query(`INSERT INTO workflows (name) VALUES ('w')`)
    await temp.db.query(
      `INSERT INTO tickets (id, number, project_id, title) VALUES ('t1', 1, 'p', 'one')`
    )
  })
  afterAll(async () => {
    await temp.drop()
  })

  it('hands a step only its own environment keys, and records the run', async () => {
    const vault = createEnvironmentService(temp.db, randomBytes(32))
    const demo = await vault.createEnvironment('demo', 'read-write')
    const prod = await vault.createEnvironment('prod', 'read-only')
    await vault.addConnection(demo, 'hubspot')
    await vault.addConnection(prod, 'hubspot')
    await vault.putSecret({ environmentId: demo, name: 'HUBSPOT_TOKEN', value: 'demo-token' })
    await vault.putSecret({ environmentId: prod, name: 'HUBSPOT_TOKEN', value: 'prod-token' })
    await vault.putSecret({ environmentId: prod, name: 'PROD_DB_URL', value: 'prod-db' })
    await vault.useForStep('build', demo)
    await vault.useForStep('release', prod)

    const build = await vault.resolveForStep({
      ticketId: 't1',
      claimNumber: 1,
      stepIndex: 0,
      stepName: 'build',
      memberId: null
    })
    expect(build?.environment).toBe('demo')
    expect(build?.secrets).toEqual({ HUBSPOT_TOKEN: 'demo-token' })
    expect(
      await vault.resolveForStep({
        ticketId: 't1',
        claimNumber: 1,
        stepIndex: 1,
        stepName: 'unmapped',
        memberId: null
      })
    ).toBeNull()

    const [recorded] = await temp.db.query<{ environment: string; secret_names: string[] }>(
      `SELECT environment, secret_names FROM run_environments`
    )
    expect(recorded).toEqual({ environment: 'demo', secret_names: ['HUBSPOT_TOKEN'] })
    const stored = await temp.db.query<{ ciphertext: Buffer }>(
      'SELECT ciphertext FROM vault_secrets'
    )
    expect(stored.every((row) => !row.ciphertext.toString('utf8').includes('token'))).toBe(true)
  })
})
