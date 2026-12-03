import { createHash } from 'node:crypto'
import { lstat, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runProcess } from '@orca/process-host'
import { afterEach, describe, expect, it } from 'vitest'

const cli = fileURLToPath(new URL('./coordinated-deployment.mjs', import.meta.url))
const roots = []
const version = '1.4.275'
const current = '1.4.274'
const target = 'fixture-server'
const id = 'fixture'
const bytes = 'isolated desktop package'
const desktopSha256 = createHash('sha256').update(bytes).digest('hex')
const serverSha256 = 'b'.repeat(64)

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

async function fixture(mode = 'success') {
  const root = await mkdtemp(join(tmpdir(), 'orca-coordinated-deployment-'))
  roots.push(root)
  const stateDirectory = join(root, 'coordinator')
  const directory = join(stateDirectory, `deployment-${id}`)
  const pkg = join(root, 'fixture.AppImage')
  const config = join(root, 'config.json')
  const rehearsals = join(root, 'rehearsals.json')
  const adapter = join(root, 'adapter.mjs')
  const command = (operation) => ({
    program: process.execPath,
    args: [adapter, root, mode, operation]
  })
  const evidence = {
    isolated: true,
    passed: true,
    target,
    version,
    desktopFrom: current,
    serverFrom: current,
    desktopSha256,
    serverSha256
  }
  const setRehearsals = (ids) =>
    writeFile(rehearsals, JSON.stringify(ids.map((runId) => ({ ...evidence, id: runId }))))

  await Promise.all([
    writeFile(pkg, bytes),
    writeFile(join(root, 'desktop'), current),
    writeFile(join(root, 'server'), current),
    setRehearsals(['a', 'b']),
    writeFile(
      config,
      JSON.stringify({
        version,
        stateDirectory,
        rehearsals,
        desktop: {
          package: pkg,
          sha256: desktopSha256,
          probe: command('probe'),
          install: command('install')
        },
        server: { target, sha256: serverSha256, command: command('server') }
      })
    ),
    writeFile(
      adapter,
      `import { appendFileSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
const [root, mode, role, ...args] = process.argv.slice(2)
const read = (file) => readFileSync(join(root, file), 'utf8')
const write = (file, value) => writeFileSync(join(root, file), value)
const emit = (value) => console.log(JSON.stringify(value))
appendFileSync(join(root, 'calls'), (role === 'server' ? args[0] : role) + '\\n')
if (role === 'probe') {
  emit({ version: read('desktop'), healthy: true })
} else if (role === 'install') {
  const [path, version, , expected] = args
  if (mode === 'desktop-fails' || expected !== read('desktop') ||
    read('server') !== version || readFileSync(path, 'utf8') !== ${JSON.stringify(bytes)}) process.exit(2)
  write('desktop', version)
} else {
  const [operation, target, deploymentId, version, sha256, expected] = args
  const receipt = { target, deploymentId, version, sha256 }
  if (operation === 'prepare' || operation === 'revalidate') {
    if (mode === 'prepare-fails') process.exit(2)
    if (operation === 'prepare') write('staged', version)
    emit({ ...receipt, staged: read('staged') === version, currentVersion: read('server') })
  } else if (operation === 'fenced-cutover') {
    if (mode === 'missing-barrier') {
      emit({ ...receipt, activeVersion: version, healthy: true, workComplete: true, oldServiceExited: true })
    } else {
      if (expected !== read('server') || read('staged') !== version) process.exit(2)
      write('server', version)
      if (mode === 'lost-server-receipt') process.exit(3)
      emit({ ...receipt, activeVersion: read('server'), healthy: true, workComplete: true,
        oldServiceExited: true, restartBlockHeldThroughVerification: true })
    }
  } else if (operation === 'verify') {
    emit({ ...receipt, activeVersion: read('server'), healthy: mode !== 'unhealthy-server' })
  } else {
    process.exit(2)
  }
}`
    )
  ])
  return {
    directory,
    lock: join(stateDirectory, 'deployment.lock'),
    run: (operation) =>
      runProcess({
        program: process.execPath,
        args: [cli, operation, config, id, version],
        timeoutMs: 10_000,
        terminationBarrier: true
      }),
    state: async () => JSON.parse(await readFile(join(directory, 'state.json'), 'utf8')),
    calls: async () => (await readFile(join(root, 'calls'), 'utf8')).trim().split('\n'),
    versions: () =>
      Promise.all(['desktop', 'server'].map((role) => readFile(join(root, role), 'utf8'))),
    setRehearsals
  }
}

describe.skipIf(!['linux', 'darwin'].includes(process.platform))(
  'coordinated deployment CLI',
  () => {
    it.each([1, 2])('prepares both machines before either switches (run %s)', async () => {
      const f = await fixture()
      const prepared = await f.run('prepare')
      expect(prepared.code, prepared.stderr).toBe(0)
      expect(await f.state()).toMatchObject({ phase: 'prepared' })
      expect(await f.versions()).toEqual([current, current])
      expect(await f.calls()).toEqual(['probe', 'prepare'])
      const cutover = await f.run('cutover')
      expect(cutover.code, cutover.stderr).toBe(0)
      expect(await f.versions()).toEqual([version, version])
      expect(await f.calls()).toEqual([
        'probe',
        'prepare',
        'probe',
        'revalidate',
        'fenced-cutover',
        'verify',
        'probe',
        'install',
        'probe'
      ])
      expect(await f.state()).toMatchObject({ phase: 'complete' })
      await expect(lstat(f.lock)).rejects.toMatchObject({ code: 'ENOENT' })
    })

    it('does not accept a partial prepare', async () => {
      const f = await fixture('prepare-fails')
      expect((await f.run('prepare')).code).toBe(1)
      expect((await f.run('cutover')).code).toBe(1)
      await expect(f.state()).rejects.toMatchObject({ code: 'ENOENT' })
      expect(await f.versions()).toEqual([current, current])
    })

    it('refuses duplicate rehearsal evidence and stale staged bytes before any switch', async () => {
      const f = await fixture()
      expect((await f.run('prepare')).code).toBe(0)
      await f.setRehearsals(['a', 'a'])
      expect((await f.run('cutover')).stderr).toContain('Two distinct')
      await f.setRehearsals(['a', 'b'])
      await writeFile(join(f.directory, 'desktop-fixture.AppImage'), 'tampered')
      expect((await f.run('cutover')).stderr).toContain('SHA-256')
      expect(await f.calls()).toEqual(['probe', 'prepare'])
      expect(await f.versions()).toEqual([current, current])
    })

    it.each([
      ['missing-barrier', current],
      ['lost-server-receipt', version],
      ['unhealthy-server', version]
    ])(
      'does not install on the desktop if the server is unverified (%s)',
      async (mode, serverVersion) => {
        const f = await fixture(mode)
        expect((await f.run('prepare')).code).toBe(0)
        const cutover = await f.run('cutover')
        expect(cutover.code).toBe(1)
        if (mode === 'missing-barrier') {
          expect(cutover.stderr).toContain('did not prove a completed, fenced cutover')
          expect(await f.calls()).not.toContain('verify')
        }
        expect(await f.state()).toMatchObject({ phase: 'server-outcome-unknown' })
        expect(await f.versions()).toEqual([current, serverVersion])
        expect((await f.run('cutover')).stderr).toContain('lock is held')
        expect(await f.calls()).not.toContain('install')
      }
    )

    it('records the verified server when desktop install fails', async () => {
      const f = await fixture('desktop-fails')
      expect((await f.run('prepare')).code).toBe(0)
      expect((await f.run('cutover')).code).toBe(1)
      expect(await f.state()).toMatchObject({ phase: 'server-verified-desktop-outcome-unknown' })
      expect(await f.versions()).toEqual([current, version])
      expect((await f.run('cutover')).stderr).toContain('lock is held')
    })
  }
)
