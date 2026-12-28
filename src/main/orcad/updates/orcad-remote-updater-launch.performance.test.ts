import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type * as NodeFsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { resetRemoteServerUpdaterForTests } from '../../runtime/hosts/management/remote-server-updater'
import { configureOrcadRemoteUpdaterForLaunch } from './orcad-remote-updater-eligibility'

const counts = vi.hoisted(() => ({ updaterLoads: 0, fileCalls: 0 }))

// The module that pulls in release lookup, archive staging, install and collection.
vi.mock('./orcad-remote-updater', () => {
  counts.updaterLoads += 1
  return { configureOrcadRemoteUpdater: async () => {} }
})

vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof NodeFsPromises>()
  const counted =
    <A extends unknown[], R>(call: (...args: A) => R) =>
    (...args: A): R => {
      counts.fileCalls += 1
      return call(...args)
    }
  // Every file call the updater and its launch gate can make.
  return {
    ...actual,
    access: counted(actual.access),
    mkdir: counted(actual.mkdir),
    open: counted(actual.open),
    readFile: counted(actual.readFile),
    readdir: counted(actual.readdir),
    realpath: counted(actual.realpath),
    rename: counted(actual.rename),
    rm: counted(actual.rm),
    stat: counted(actual.stat),
    writeFile: counted(actual.writeFile)
  }
})

const roots: string[] = []
afterEach(() => {
  // Why: launch gates record an unavailable reason in a module later shared-worker files reuse.
  resetRemoteServerUpdaterForTests()
  for (const root of roots.splice(0)) {
    rmSync(root, { recursive: true, force: true })
  }
})

/** A published Node package, or a Bun one, with a writable data root. */
function installedPackage(runtimeLine: string) {
  const root = mkdtempSync(join(tmpdir(), 'orcad-launch-'))
  roots.push(root)
  mkdirSync(join(root, 'orca-server', 'bin'), { recursive: true })
  mkdirSync(join(root, 'data'))
  writeFileSync(join(root, 'orca-server', 'bin', 'orca-ide'), '')
  writeFileSync(
    join(root, 'orca-server', 'VERSION'),
    `orca 1.4.300\norcad 0.1.0+aaaaaaaaaaaa\ntarget linux-x64-glibc\n${runtimeLine}\n`
  )
  return {
    installRoot: join(root, 'orca-server', 'orcad'),
    userDataPath: join(root, 'data'),
    getShutdownTrigger: () => null
  }
}

const SUPERVISED_LINUX = {
  platform: 'linux',
  arch: 'x64',
  supervisorOwned: true,
  managed: false
} as const

// Guards the #53574 perf finding: every launch paid for the updater graph before any startup gate.
describe('updater load at launch', () => {
  it.each([
    ['has no supervisor that performs cutovers', { supervisorOwned: false }],
    ['is a managed slot', { managed: true }],
    ['is not Linux', { platform: 'darwin' }],
    ['is an architecture with no published build', { arch: 'ia32' }]
  ] as const)('loads nothing and reads no file when the launch %s', async (_name, launch) => {
    const node = installedPackage('node 24.1.0')
    counts.updaterLoads = 0
    counts.fileCalls = 0

    await expect(
      configureOrcadRemoteUpdaterForLaunch({ ...SUPERVISED_LINUX, ...launch }, node)
    ).resolves.toBe(false)

    expect(counts.updaterLoads).toBe(0)
    expect(counts.fileCalls).toBe(0)
  })

  it('loads nothing for an unknown install and loads the updater once for a server package', async () => {
    const unknown = installedPackage('runtime other')
    const node = installedPackage('node 24.1.0')
    counts.updaterLoads = 0

    await expect(configureOrcadRemoteUpdaterForLaunch(SUPERVISED_LINUX, unknown)).resolves.toBe(
      false
    )
    expect(counts.updaterLoads).toBe(0)

    await expect(configureOrcadRemoteUpdaterForLaunch(SUPERVISED_LINUX, node)).resolves.toBe(true)
    expect(counts.updaterLoads).toBe(1)
  })
})
