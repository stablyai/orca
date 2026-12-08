import { readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { ORCAD_MANAGED_ACTIVATION_ROOT_ENV } from '../../../shared/remote-runtime/serve-supervisor/orcad-managed-launch-env'
import {
  consumeOrcadStartupQualification,
  isQualifiableOrcadSlot,
  orcadStartupQualificationKey,
  orcadStartupQualificationUnchangedBy,
  recordOrcadStartupQualification
} from './orcad-startup-qualification'
import { createQualifiableOrcadSlot } from './testing/qualifiable-orcad-slot-fixture'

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

  it('vouches once for a slot the full check left untouched', async () => {
    const { slotDir, version } = await createQualifiableOrcadSlot()

    const { key } = await orcadStartupQualificationUnchangedBy(
      slotDir,
      version,
      async () => 'checked'
    )
    expect(key).not.toBeNull()
    await recordOrcadStartupQualification(slotDir, key!)

    const atLaunch = await orcadStartupQualificationKey(slotDir, version)
    expect(await consumeOrcadStartupQualification(slotDir, atLaunch)).toBe(true)
    expect(await consumeOrcadStartupQualification(slotDir, atLaunch)).toBe(false)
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

  it.each([
    ['ORCA_USE_RUST_PTY_HOST', { ORCA_USE_RUST_PTY_HOST: '1' }, { ORCA_USE_RUST_PTY_HOST: '0' }],
    [
      'ORCA_TERMINAL_HOST_BIN',
      { ORCA_TERMINAL_HOST_BIN: '/a/orca-terminal-host' },
      { ORCA_TERMINAL_HOST_BIN: '/b/orca-terminal-host' }
    ]
  ] as const)(
    'invalidates qualification when %s changes',
    async (_name, initialEnv, changedEnv) => {
      const { slotDir, version, userDataPath } = await createQualifiableOrcadSlot()
      const runtime = join(userDataPath, 'node')
      await writeFile(runtime, '// runtime 1\n')
      await recordOrcadStartupQualification(
        slotDir,
        await orcadStartupQualificationKey(slotDir, version, initialEnv, runtime)
      )

      const atLaunch = await orcadStartupQualificationKey(slotDir, version, changedEnv, runtime)
      expect(await consumeOrcadStartupQualification(slotDir, atLaunch)).toBe(false)
    }
  )
})
