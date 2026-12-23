import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV } from '../contracts'
import { createTemporaryDatabase, startNewTickets } from '../db/__fixtures__/temporary-database'
import { createEngine } from '../engine'
import { readEnvFile, writeEnvFile } from './env-file'
import { followRunAgentsOff, prepareHostMachine } from './host-machine'
import { writeServiceState, readServiceState } from './service-state'

const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quibo-service-'))
const files = {
  envFile: path.join(directory, 'engine.env'),
  stateFile: path.join(directory, 'state.json')
}

afterEach(() => fs.rmSync(directory, { recursive: true, force: true }))

describe('engine service', () => {
  it.skipIf(process.platform === 'win32')('keeps the env file owner-only', () => {
    writeEnvFile(files.envFile, { QUIBO_ENGINE_DSN: 'postgres://u:p=1@localhost/q' })
    expect(fs.statSync(files.envFile).mode & 0o777).toBe(0o600)
    expect(readEnvFile(files.envFile)).toEqual({
      QUIBO_ENGINE_DSN: 'postgres://u:p=1@localhost/q'
    })
    fs.chmodSync(files.envFile, 0o640)
    expect(() => readEnvFile(files.envFile)).toThrow('mode 600')
  })

  it.skipIf(!process.env[TEST_DSN_ENV])(
    'turns run agents off after an install or upgrade, and only then',
    async () => {
      const database = await createTemporaryDatabase()
      const engine = createEngine({
        dsn: database.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'fake',
        options: {}
      })
      try {
        await engine.db.migrate()
        writeEnvFile(files.envFile, {})
        const first = await prepareHostMachine(engine, files, '1')
        expect(first.runAgents).toBe(false)
        const { QUIBO_ENGINE_TOKEN: token } = readEnvFile(files.envFile)
        const actor = await engine.authenticator.authenticate(token)
        await engine.machines.setRunAgents(actor!, first.id, true)

        const restarted = await prepareHostMachine(engine, files, '1')
        expect(restarted).toMatchObject({ id: first.id, runAgents: true })
        expect(readEnvFile(files.envFile).QUIBO_ENGINE_TOKEN).toBe(token)

        expect((await prepareHostMachine(engine, files, '2')).runAgents).toBe(false)
        await engine.machines.setRunAgents(actor!, first.id, true)
        writeServiceState(files.stateFile, {
          machineId: readServiceState(files.stateFile).machineId
        })
        expect((await prepareHostMachine(engine, files, '2')).runAgents).toBe(false)
      } finally {
        await engine.db.close()
        await database.drop()
      }
    }
  )

  it.skipIf(!process.env[TEST_DSN_ENV])(
    'writes a new token while running only once run agents is off and no run is left',
    async () => {
      const database = await createTemporaryDatabase()
      const engine = createEngine({
        dsn: database.dsn,
        host: '127.0.0.1',
        port: 0,
        runner: 'fake',
        options: {}
      })
      let unfollow: (() => void) | undefined
      try {
        await engine.db.migrate()
        writeEnvFile(files.envFile, {})
        const machine = await prepareHostMachine(engine, files, '1')
        const stored = () => readEnvFile(files.envFile).QUIBO_ENGINE_TOKEN
        const holder = () => engine.authenticator.authenticate(stored())
        const actor = (await holder())!
        unfollow = await followRunAgentsOff(engine, files.envFile, machine.id, null, 20)
        // ast-grep-ignore: test-no-real-time-wait -- proving nothing gets written has no condition to wait on
        const settle = () => new Promise((resolve) => setTimeout(resolve, 600))

        await engine.machines.revokeToken(actor, machine.id)
        await settle()
        expect(await holder()).toBeNull()

        await engine.machines.setRunAgents(actor, machine.id, true)
        await engine.db.query(`INSERT INTO projects (id, name) VALUES ('p', 'P')`)
        await startNewTickets(engine.db)
        const ticket = await engine.tickets.create(actor, { projectId: 'p', title: 'T' })
        const claim = await engine.claims.claim({ ...actor, kind: 'engine' }, ticket.id, machine.id)
        const old = stored()
        await engine.machines.setRunAgents(actor, machine.id, false)
        await settle()
        expect(stored()).toBe(old)

        await engine.claims.release({ ...actor, kind: 'engine' }, claim!)
        await expect.poll(stored, { timeout: 5000 }).not.toBe(old)
        expect((await holder())?.kind).toBe('person')
        expect(await engine.authenticator.authenticate(old)).toBeNull()
      } finally {
        unfollow?.()
        await engine.db.close()
        await database.drop()
      }
    }
  )
})
