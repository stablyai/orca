import { readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { setDefaultProcessLauncher } from '@orca/process-host'
import { ORCAD_SERVER_ENTRY_FILENAME } from '#shared/remote-runtime/orcad-distribution/orcad-artifacts'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import { preflightBundledOrcadStartup } from './orcad-profile-preflight'
import {
  consumeOrcadStartupQualification,
  isQualifiableOrcadSlot,
  orcadStartupQualificationKey,
  orcadStartupQualificationUnchangedBy,
  recordOrcadStartupQualification
} from './orcad-startup-qualification'
import { createQualifiableOrcadSlot } from './testing/qualifiable-orcad-slot-fixture'

const STARTUP_READINESS_TIMEOUT_RE = /^The bundled Orca runtime readiness check timed out$/

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

/** Same length and same mtime: only the inode change time tells the files apart. */
async function rewriteInPlace(path: string): Promise<void> {
  const before = await stat(path)
  const text = await readFile(path, 'utf8')
  await writeFile(path, text.replace(/^\/\//, '/*').replace(/\n$/, '*'))
  await utimes(path, before.atime, before.mtime)
}

describe('startup qualification of a standalone slot', () => {
  it('identifies a readiness timeout when the startup child writes no diagnostics', async () => {
    const { slotDir } = await createQualifiableOrcadSlot()
    const entry = join(slotDir, ORCAD_SERVER_ENTRY_FILENAME)
    await writeFile(entry, 'setTimeout(() => {}, 5000)\n')

    const argv = process.argv
    process.argv = [process.execPath, entry]
    // Shorten the fixture's deadline while keeping the real runner and termination barrier.
    setDefaultProcessLauncher((spec) => {
      if (spec.args?.[0] === entry) {
        spec.timeoutMs = 0
      }
      return null
    })
    try {
      await expect(preflightBundledOrcadStartup()).rejects.toThrow(STARTUP_READINESS_TIMEOUT_RE)
    } finally {
      setDefaultProcessLauncher(null)
      process.argv = argv
    }
  })

  it('admits only a slot directly under the serving profile, or a managed one', async () => {
    const { userDataPath, slotDir } = await createQualifiableOrcadSlot()
    const profile = { ORCA_USER_DATA: userDataPath }

    expect(await isQualifiableOrcadSlot(slotDir, profile, undefined)).toBe(true)
    expect(
      await isQualifiableOrcadSlot(
        slotDir,
        { ORCA_USER_DATA: join(userDataPath, 'other') },
        undefined
      )
    ).toBe(false)
    expect(
      await isQualifiableOrcadSlot(
        join(userDataPath, '.orca-remote', 'runtimes'),
        profile,
        undefined
      )
    ).toBe(false)
    expect(await isQualifiableOrcadSlot('/opt/orca-server/orcad', profile, undefined)).toBe(false)

    // A data root configured through a link owns the same slots, whichever spelling the slot has.
    const alias = `${userDataPath}-alias`
    await symlink(userDataPath, alias)
    cleanups.push(() => rm(alias, { force: true }))
    const aliased = { ORCA_USER_DATA: alias }
    expect(await isQualifiableOrcadSlot(slotDir, aliased, undefined)).toBe(true)
    expect(
      await isQualifiableOrcadSlot(
        join(alias, '.orca-remote', basename(slotDir)),
        profile,
        undefined
      )
    ).toBe(true)
    expect(await isQualifiableOrcadSlot('/opt/orca-server/orcad', aliased, undefined)).toBe(false)
    expect(
      await isQualifiableOrcadSlot(
        '/opt/orca-server/orcad',
        { [ORCAD_MANAGED_ACTIVATION_ROOT_ENV]: '/x' },
        undefined
      )
    ).toBe(true)
  })

  it('does not vouch when a file changed while the full check ran', async () => {
    const { slotDir, version, artifacts } = await createQualifiableOrcadSlot()

    const { key } = await orcadStartupQualificationUnchangedBy(slotDir, version, () =>
      rewriteInPlace(join(slotDir, artifacts[0]))
    )

    expect(key).toBeNull()
  })

  it.each(['artifact', 'runtime', 'environment'] as const)(
    'requires the full check again after the %s changes',
    async (changed) => {
      const { slotDir, version, artifacts, userDataPath } = await createQualifiableOrcadSlot()
      const runtime = join(userDataPath, 'node')
      await writeFile(runtime, '// runtime 1\n')
      const env = { TMPDIR: '/tmp/one' }
      await recordOrcadStartupQualification(
        slotDir,
        await orcadStartupQualificationKey(slotDir, version, env, runtime)
      )

      if (changed === 'artifact') {
        await rewriteInPlace(join(slotDir, artifacts.at(-1)!))
      } else if (changed === 'runtime') {
        await rewriteInPlace(runtime)
      }
      const atLaunch = await orcadStartupQualificationKey(
        slotDir,
        version,
        changed === 'environment' ? { TMPDIR: '/tmp/two' } : env,
        runtime
      )

      expect(await consumeOrcadStartupQualification(slotDir, atLaunch)).toBe(false)
    }
  )
})
