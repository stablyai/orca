import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { codexStateAbsent, sqliteDatabaseAbsent } from './foreign-sqlite-presence'

it('does not skip a redirected Codex index or pending session backfill', async () => {
  const home = await mkdtemp(join(tmpdir(), 'orca-codex-home-'))
  const request = { codexHomePath: home, sqliteHomeEnv: null, countSessions: true }
  try {
    expect(await codexStateAbsent(request)).toBe(true)
    const shared = join(home, 'shared')
    await mkdir(shared)
    await writeFile(join(shared, 'state_7.sqlite'), '')
    expect(await codexStateAbsent({ ...request, sqliteHomeEnv: shared })).toBe(false)
    await writeFile(join(home, 'config.toml'), `sqlite_home = ${JSON.stringify(shared)}`)
    expect(await codexStateAbsent(request)).toBe(false)
    await rm(join(home, 'config.toml'))
    await mkdir(join(home, 'sessions'))
    await writeFile(join(home, 'sessions', 'rollout.jsonl'), '')
    expect(await codexStateAbsent(request)).toBe(false)
  } finally {
    await rm(home, { recursive: true, force: true })
  }
})

it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)(
  'distinguishes a missing credential database from a WAL or a denied directory',
  async () => {
    const home = await mkdtemp(join(tmpdir(), 'orca-sqlite-permissions-'))
    const db = join(home, 'credentials.db')
    try {
      expect(await sqliteDatabaseAbsent(db)).toBe(true)
      await writeFile(`${db}-wal`, '')
      expect(await sqliteDatabaseAbsent(db)).toBe(false)
      await rm(`${db}-wal`)
      await chmod(home, 0)
      expect(await sqliteDatabaseAbsent(db)).toBe(false)
    } finally {
      await chmod(home, 0o700)
      await rm(home, { recursive: true, force: true })
    }
  }
)
