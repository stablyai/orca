import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { TEST_DSN_ENV, type Actor, type Member, type Role } from '../contracts'
import { createDatabase } from '../db'
import {
  createTemporaryDatabase,
  type TemporaryDatabase
} from '../db/__fixtures__/temporary-database'
import { createEngine } from '../engine'
import { syncDatabases } from '../sync'
import { prepareCentralCopy } from './central-copy'
import { writeEnvFile } from './env-file'
import { prepareHostMachine } from './host-machine'

type Engine = ReturnType<typeof createEngine>

const config = { host: '127.0.0.1', port: 0, runner: 'fake', options: {} } as const

describe.skipIf(!process.env[TEST_DSN_ENV])('invite, login and roles', () => {
  let directory: string
  let central: TemporaryDatabase
  let owner: Engine
  let actor: Actor
  const temps: TemporaryDatabase[] = []
  const engines: Engine[] = []
  const invited: Member[] = []

  async function database(): Promise<TemporaryDatabase> {
    const temp = await createTemporaryDatabase()
    temps.push(temp)
    return temp
  }

  /** An invite is a member plus a one-time password for their own central login. */
  async function invite(role: Role): Promise<{ member: Member; centralDsn: string }> {
    const member = await owner.members.add(actor, role, role)
    invited.push(member)
    const { login, password } = await owner.members.createLogin(actor, member.id)
    const url = new URL(central.dsn)
    url.username = login
    url.password = password
    return { member, centralDsn: url.toString() }
  }

  /** What the service does on a teammate's computer before it starts listening. */
  async function join(role: Role, centralDsn: string) {
    const { dsn } = await database()
    const engine = createEngine({ ...config, dsn, centralDsn })
    engines.push(engine)
    await engine.db.migrate()
    const memberId = await prepareCentralCopy(engine.db, { ...config, dsn }, centralDsn)
    const files = {
      envFile: path.join(directory, `${role}.env`),
      stateFile: path.join(directory, `${role}.json`)
    }
    writeEnvFile(files.envFile, {})
    const machine = await prepareHostMachine(engine, files, '1', memberId)
    const login = createDatabase({ config: { dsn: centralDsn } })
    try {
      await syncDatabases(engine.db, login)
    } finally {
      await login.close()
    }
    return { memberId, machine }
  }

  async function asLogin(centralDsn: string, sql: string) {
    const db = createDatabase({ config: { dsn: centralDsn } })
    try {
      return await db.query(sql)
    } finally {
      await db.close()
    }
  }

  beforeEach(async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), 'quibo-roles-'))
    central = await database()
    await central.db.migrate()
    owner = createEngine({ ...config, dsn: central.dsn })
    engines.push(owner)
    const nobody = { kind: 'engine', memberId: null, machineId: null, role: 'owner' } as const
    const first = await owner.members.add(nobody, 'owner', 'owner')
    actor = { ...nobody, memberId: first.id }
  })

  afterEach(async () => {
    // Logins are cluster-wide roles, so dropping the databases would leave them behind.
    for (const member of invited.splice(0)) {
      await owner.members.remove(actor, member.id).catch(() => {})
    }
    await Promise.all(engines.splice(0).map((engine) => engine.stop()))
    for (const temp of temps.splice(0)) {
      await temp.drop()
    }
    fs.rmSync(directory, { recursive: true, force: true })
  })

  it('lets every invited role join, and the database itself refuses a viewer', async () => {
    const roles = ['admin', 'member', 'viewer', 'cloud-runner'] as const
    const logins: Record<string, { member: Member; centralDsn: string }> = {}
    for (const role of roles) {
      logins[role] = await invite(role)
      const joined = await join(role, logins[role].centralDsn)
      expect([
        role,
        await central.db.query(`SELECT type, data FROM events WHERE type LIKE '%.conflict'`)
      ]).toEqual([role, []])
      expect(joined.memberId).toBe(logins[role].member.id)
      // A viewer may not run a machine; every other role's computer reaches central.
      const shared = await central.db.query('SELECT 1 FROM machines WHERE id = $1', [
        joined.machine.id
      ])
      expect(shared).toHaveLength(role === 'viewer' ? 0 : 1)
    }

    const addProject = `INSERT INTO projects (id, name, folder) VALUES ('p', 'p', '/tmp/p')`
    const refused = { code: '42501' }
    await expect(asLogin(logins.viewer.centralDsn, addProject)).rejects.toMatchObject(refused)
    await expect(asLogin(logins.member.centralDsn, addProject)).rejects.toMatchObject(refused)
    await asLogin(logins.admin.centralDsn, addProject)

    await owner.members.setRole(actor, logins.admin.member.id, 'viewer')
    await expect(
      asLogin(logins.admin.centralDsn, addProject.replaceAll(`'p'`, `'q'`))
    ).rejects.toMatchObject(refused)

    await owner.members.remove(actor, logins.member.member.id)
    await expect(asLogin(logins.member.centralDsn, 'SELECT 1')).rejects.toThrow()
  })
})
