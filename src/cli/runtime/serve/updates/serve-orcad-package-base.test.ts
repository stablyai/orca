import { createHash } from 'node:crypto'
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCAD_TARBALL_CORE_ARTIFACTS } from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { formatServeRuntimeSelection } from '../../../../shared/remote-runtime/serve-supervisor/orcad-local-serve-selection'
import { selectSupervisedOrcadBoot } from './serve-orcad-slot-selection'
import { readSupervisedOrcadBase } from './serve-orcad-supervised-base'
import { ACTIVE, createProfile, HOST, NODE_SHA } from './testing/supervised-orcad-profile-fixture'

const PACKAGE_BUILD = '0.1.0+222222222222'

afterEach(() => vi.unstubAllEnvs())

/** A desktop package beside the profile, whose serve has unpacked its server into the profile. */
async function createPackageProfile(packageVersion: string) {
  const profile = await createProfile()
  const resources = join(profile.appRoot, '..', 'Orca', 'resources')
  const appRoot = join(resources, 'app.asar.unpacked')
  await mkdir(join(appRoot, 'out'), { recursive: true })
  await writeFile(join(appRoot, 'out', 'package.json'), JSON.stringify({ version: packageVersion }))
  await mkdir(join(resources, 'orcad-template'), { recursive: true })
  await writeFile(join(resources, 'orcad-template', 'orcad-template.json'), '{"schemaVersion":3}')
  const targetRoot = join(profile.userDataPath, 'orcad-artifacts', 'linux-x64-glibc')
  const buildDir = join(targetRoot, PACKAGE_BUILD)
  await mkdir(join(buildDir, 'out', 'cli'), { recursive: true })
  for (const artifact of ORCAD_TARBALL_CORE_ARTIFACTS) {
    await writeFile(
      join(buildDir, artifact),
      artifact === '.runtime-node' ? `${NODE_SHA}\n` : '// package launcher\n'
    )
  }
  await writeFile(join(buildDir, 'out', 'package.json'), '{}')
  const runtime = join(targetRoot, 'runtimes', `node-${NODE_SHA}`, 'bin', 'node')
  await mkdir(join(runtime, '..'), { recursive: true })
  await writeFile(runtime, `#!/bin/sh\nexec ${JSON.stringify(process.execPath)} "$@"\n`)
  await chmod(runtime, 0o755)
  // The package's executable answers the serve selection with the build it unpacked.
  const executable = join(resources, '..', 'orca')
  const selection = formatServeRuntimeSelection({
    kind: 'orcad',
    runtime,
    entry: join(buildDir, 'orcad-server.js'),
    version: PACKAGE_BUILD
  })
  await writeFile(executable, `#!/bin/sh\necho '${selection}'\n`)
  await chmod(executable, 0o755)
  vi.stubEnv('ORCA_APP_EXECUTABLE', executable)
  const buildHash = createHash('sha256').update('// package launcher\n').digest('hex').slice(0, 16)
  const select = () =>
    selectSupervisedOrcadBoot({
      appRoot,
      userDataPath: profile.userDataPath,
      conn: profile.conn,
      host: HOST
    })
  return { ...profile, appRoot, buildDir, buildHash, select }
}

describe.skipIf(process.platform === 'win32')(
  'a supervised server whose base is the desktop package',
  () => {
    it('reads a standalone Bun package as Bun', async () => {
      const profile = await createPackageProfile('1.4.290')
      const template = join(profile.appRoot, '..', 'orcad-template', 'orcad-template.json')
      await writeFile(template, '{"schemaVersion":6,"runtime":"standalone-bun"}')
      await expect(
        readSupervisedOrcadBase(profile.appRoot, profile.userDataPath)
      ).resolves.toMatchObject({
        kind: 'package',
        runtime: 'standalone-bun'
      })
    })

    it('leaves a package without a server to Electron unless the profile already took an update', async () => {
      const profile = await createPackageProfile('1.4.290')
      await rm(join(profile.appRoot, '..', 'orcad-template', 'orcad-template.json'))
      await expect(profile.select()).resolves.toMatchObject({ kind: 'blocked', retry: true })
      await rm(profile.recordPath)
      await expect(profile.select()).resolves.toEqual({ kind: 'base', reason: 'not-node-tarball' })
    })

    it('waits when it cannot tell whether a package without a server already took an update', async () => {
      const profile = await createPackageProfile('1.4.290')
      await rm(join(profile.appRoot, '..', 'orcad-template', 'orcad-template.json'))
      const remote = join(profile.userDataPath, '.orca-remote')
      await chmod(remote, 0o600)
      try {
        await expect(profile.select()).resolves.toMatchObject({ kind: 'blocked', retry: true })
      } finally {
        await chmod(remote, 0o700)
      }
    })

    it('waits for a package it cannot read instead of booting it over the active slot', async () => {
      const profile = await createPackageProfile('1.4.290')
      await writeFile(join(profile.appRoot, 'out', 'package.json'), '{')
      await expect(profile.select()).resolves.toMatchObject({
        kind: 'blocked',
        code: 'orcad_boot_base_unreadable',
        retry: true
      })
    })

    it('boots a strictly newer package over the active slot, and the slot otherwise', async () => {
      const newer = await createPackageProfile('1.4.301')
      await expect(newer.select()).resolves.toEqual({ kind: 'base', reason: 'newer-base' })

      const same = await createPackageProfile('1.4.300')
      await expect(same.select()).resolves.toMatchObject({
        kind: 'active',
        slot: { version: ACTIVE }
      })
    })

    it("rolls an unusable first update back to the package's own build, and only to that build", async () => {
      const profile = await createPackageProfile('1.4.290')
      await rm(join(profile.activeDir, 'orcad.js'))
      await profile.writeRecord({
        previous: null,
        previousAppVersion: undefined,
        previousBase: { orcadVersion: PACKAGE_BUILD, buildHash: profile.buildHash }
      })
      await expect(profile.select()).resolves.toEqual({ kind: 'base', reason: 'rolled-back' })

      const replaced = await createPackageProfile('1.4.290')
      await rm(join(replaced.activeDir, 'orcad.js'))
      await replaced.writeRecord({
        previous: null,
        previousAppVersion: undefined,
        previousBase: { orcadVersion: PACKAGE_BUILD, buildHash: 'f'.repeat(16) }
      })
      await expect(replaced.select()).resolves.toMatchObject({ kind: 'blocked', slot: ACTIVE })
    })
  }
)
