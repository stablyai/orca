import { expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor } from '../contracts'
import { createTemporaryDatabase } from '../db/__fixtures__/temporary-database'
import { createEngine } from '../engine'
import { prepareCentralCopy } from '../service/central-copy'

const owner: Actor = { kind: 'person', memberId: 'owner', machineId: null, role: 'owner' }

it.skipIf(!process.env[TEST_DSN_ENV])(
  'keeps a linked engine’s workflow and definition edits in central',
  async () => {
    const central = await createTemporaryDatabase()
    const local = await createTemporaryDatabase()
    try {
      await central.db.migrate()
      await local.db.migrate()
      await central.db.query(`INSERT INTO members (id, name, role) VALUES ('owner', 'O', 'owner')`)
      const config = {
        dsn: local.dsn,
        centralDsn: central.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'fake' as const,
        options: {}
      }
      await prepareCentralCopy(local.db, config, config.centralDsn)
      const engine = createEngine(config)
      try {
        await engine.workflows.save(owner, {
          name: 'f',
          steps: [{ name: 'build', needsApproval: false }],
          runner: { kind: 'any' },
          requiredSecrets: []
        })
        await engine.definitions.save(owner, { kind: 'skill', name: 'sk', content: 'v1' })
      } finally {
        await engine.db.close()
      }
      for (const { db } of [central, local]) {
        expect(await db.query('SELECT steps FROM workflows WHERE name = $1', ['f'])).toEqual([
          { steps: [{ name: 'build', needsApproval: false }] }
        ])
        expect(await db.query('SELECT content FROM definitions')).toEqual([{ content: 'v1' }])
      }
    } finally {
      await local.drop()
      await central.drop()
    }
  },
  60_000
)
