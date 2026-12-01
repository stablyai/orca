import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { readRemoteServerInstallFailure } from '../../../shared/remote-runtime/host-updates/remote-server-install-failure-probe'
import { orcadUpdateNoticePath } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { createOrcadRemoteUpdaterController } from './orcad-remote-updater'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!
    await chmod(dir, 0o755).catch(() => undefined)
    await rm(dir, { recursive: true, force: true })
  }
})

async function createStandaloneTarballFixture(root: string): Promise<{ installRoot: string }> {
  const baseDir = join(root, 'orca-server')
  await mkdir(join(baseDir, 'orcad'), { recursive: true })
  await mkdir(join(baseDir, 'bin'), { recursive: true })
  await writeFile(
    join(baseDir, 'VERSION'),
    'orca 1.4.290\norcad 0.1.0+111111111111\nnode 22.14.0\ntarget linux-x64-glibc\n'
  )
  await writeFile(join(baseDir, 'bin', 'orca-ide'), '#!/bin/sh\n')
  return { installRoot: join(baseDir, 'orcad') }
}

describe('createOrcadRemoteUpdaterController capability gating', () => {
  it('advertises updater.remote-control.v1 only when all safe conditions hold', async () => {
    const root = await makeTempDir('orca-updater-gate-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    const { installRoot } = await createStandaloneTarballFixture(root)

    const baseOpts = {
      userDataPath,
      installRoot,
      supervised: true,
      managedActivationRoot: false,
      appImagePath: false,
      platform: 'linux' as const,
      arch: 'x64',
      getAppVersion: () => '1.4.290',
      getShutdownTrigger: () => null
    }

    const enabled = await createOrcadRemoteUpdaterController(baseOpts)
    expect(enabled.advertisesCapability).toBe(true)
    expect(enabled.support).toEqual({
      installMode: 'supervised-headless-serve',
      automatic: true,
      reason: 'available'
    })

    // Unsupervised stays manual.
    const unsupervised = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      supervised: false
    })
    expect(unsupervised.advertisesCapability).toBe(false)
    expect(unsupervised.support).toEqual({
      installMode: 'unsupported-headless-serve',
      automatic: false,
      reason: 'manual-service-update-required'
    })
    expect(() => unsupervised.adapter.check('rt-1')).toThrow(/remote_update_manual_required/)

    // SSH/WSL managed host stays manual (desktop updates it over SSH/WSL).
    const managed = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      managedActivationRoot: true
    })
    expect(managed.advertisesCapability).toBe(false)

    // AppImage stays manual.
    const appImage = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      appImagePath: true
    })
    expect(appImage.advertisesCapability).toBe(false)

    // Non-Linux stays manual.
    const mac = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      platform: 'darwin'
    })
    expect(mac.advertisesCapability).toBe(false)

    // Non-tarball (desktop orcad-artifacts dir) stays manual.
    const desktopArtifacts = join(root, 'desktop-orcad')
    await mkdir(desktopArtifacts, { recursive: true })
    const nonTarball = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      installRoot: desktopArtifacts
    })
    expect(nonTarball.advertisesCapability).toBe(false)

    // First-cutover candidate slot has transaction.json before orcad-active.json is committed.
    const activatedSlot = join(userDataPath, '.orca-remote', 'orcad-0.1.0+222222222222')
    const txDir = join(userDataPath, '.orca-remote', '.orcad-activation-transaction')
    await mkdir(activatedSlot, { recursive: true })
    await mkdir(txDir, { recursive: true })
    await writeFile(join(txDir, 'transaction.json'), JSON.stringify({ schemaVersion: 1 }))
    const fromFirstCutoverCandidate = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      installRoot: activatedSlot
    })
    expect(fromFirstCutoverCandidate.advertisesCapability).toBe(true)

    // Committed slot under <userDataPath>/.orca-remote/ is recognized when orcad-active.json exists.
    await rm(txDir, { recursive: true, force: true })
    await writeFile(
      join(userDataPath, '.orca-remote', 'orcad-active.json'),
      JSON.stringify({ schemaVersion: 1, active: '0.1.0+222222222222' })
    )
    const fromSlot = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      installRoot: activatedSlot
    })
    expect(fromSlot.advertisesCapability).toBe(true)
  })

  it('surfaces persisted rollback notice on startup and across new runtimeId in failure probe', async () => {
    const root = await makeTempDir('orca-updater-notice-')
    const userDataPath = join(root, 'profile')
    await mkdir(join(userDataPath, '.orca-remote'), { recursive: true })
    const { installRoot } = await createStandaloneTarballFixture(root)

    await writeFile(
      orcadUpdateNoticePath(userDataPath),
      JSON.stringify({
        schemaVersion: 1,
        failurePhase: 'install',
        targetVersion: '1.4.300',
        message: 'Update to 1.4.300 failed health check and was rolled back.',
        failedAt: new Date().toISOString()
      })
    )

    const controller = await createOrcadRemoteUpdaterController({
      userDataPath,
      installRoot,
      supervised: true,
      managedActivationRoot: false,
      appImagePath: false,
      platform: 'linux',
      arch: 'x64',
      getAppVersion: () => '1.4.290',
      getShutdownTrigger: () => null
    })
    const snapshot = await controller.adapter.getSnapshot('rt-incumbent-restarted')
    expect(snapshot.status).toEqual({
      state: 'error',
      failurePhase: 'install',
      version: '1.4.300',
      message: 'Update to 1.4.300 failed health check and was rolled back.',
      retryable: true
    })

    // Client waiting after updater.install receives prompt failure even though runtimeId changed.
    const failure = await readRemoteServerInstallFailure(
      'env-1',
      { getUpdaterStatus: async () => snapshot },
      {
        accepted: true,
        fromVersion: '1.4.290',
        targetVersion: '1.4.300',
        runtimeId: 'rt-incumbent-original'
      },
      { runtimeId: 'rt-incumbent-restarted' }
    )
    expect(failure?.state).toBe('error')
    expect(failure?.failurePhase).toBe('install')
    expect(failure?.version).toBe('1.4.300')

    // Unrelated targetVersion error on a different runtimeId is ignored.
    const unrelated = await readRemoteServerInstallFailure(
      'env-1',
      { getUpdaterStatus: async () => snapshot },
      {
        accepted: true,
        fromVersion: '1.4.290',
        targetVersion: '1.4.301',
        runtimeId: 'rt-incumbent-original'
      },
      { runtimeId: 'rt-incumbent-restarted' }
    )
    expect(unrelated).toBeNull()
  })
})
