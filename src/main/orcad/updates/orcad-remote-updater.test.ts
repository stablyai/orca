import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_SERVER_UPDATE_CAPABILITY,
  REMOTE_SERVER_UPDATE_PINNED_CAPABILITY
} from '../../../shared/remote-runtime/host-catalog/remote-server-update'
import { readRemoteServerInstallFailure } from '../../../shared/remote-runtime/host-updates/remote-server-install-failure-probe'
import {
  orcadPendingActivationPath,
  orcadUpdateNoticePath
} from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import {
  configureOrcadRemoteUpdater,
  createOrcadRemoteUpdaterController
} from './orcad-remote-updater'
import {
  assertOrcadTerminalRestartSafe,
  stageAndPreflightOrcadRelease
} from './orcad-remote-updater-staging'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'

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

    // Fresh nonexistent profile inside a writable parent advertises capability on first boot.
    const freshUserData = join(root, 'brand-new-profile')
    const freshProfile = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      userDataPath: freshUserData
    })
    expect(freshProfile.advertisesCapability).toBe(true)

    // Nonexistent profile inside a read-only parent stays manual.
    const roParent = join(root, 'ro-parent')
    await mkdir(roParent, { recursive: true })
    await chmod(roParent, 0o500)
    try {
      const underRoParent = await createOrcadRemoteUpdaterController({
        ...baseOpts,
        userDataPath: join(roParent, 'new-profile')
      })
      expect(underRoParent.advertisesCapability).toBe(false)
    } finally {
      await chmod(roParent, 0o700)
    }

    // Existing read-only .orca-remote inside a writable profile stays manual.
    const roUserData = join(root, 'profile-ro-remote')
    const roRemoteDir = join(roUserData, '.orca-remote')
    await mkdir(roRemoteDir, { recursive: true })
    await chmod(roRemoteDir, 0o500)
    try {
      const roRemote = await createOrcadRemoteUpdaterController({
        ...baseOpts,
        userDataPath: roUserData
      })
      expect(roRemote.advertisesCapability).toBe(false)
    } finally {
      await chmod(roRemoteDir, 0o700)
    }
  })

  it('uses live terminal census rather than hardcoded liveSessions for 2-gen daemon protocol jumps', async () => {
    const root = await makeTempDir('orca-updater-crossing-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    const { installRoot } = await createStandaloneTarballFixture(root)
    const host = getRemoteHostPlatform('linux-x64')
    const release = {
      tag: 'v1.4.300',
      version: '1.4.300',
      assetName: 'orca-server-linux-x64.tar.gz',
      tarballUrl: 'https://example.invalid/orca.tar.gz',
      expectedSha256: 'a'.repeat(64)
    }
    const baseStageOpts = {
      userDataPath,
      installRoot,
      arch: 'x64' as const,
      host,
      release,
      onPercent: () => undefined,
      gcUnpinnedSlots: async () => undefined,
      downloadRelease: async () => ({
        stagingDir: join(root, 'stage-noop'),
        topDir: join(root, 'top'),
        orcadDir: join(root, 'orcad'),
        appVersion: '1.4.300',
        fullVersion: '0.1.0+333333333333',
        nodeVersion: '22.14.0',
        nodeSha256: 'b'.repeat(64),
        bundledNodeExecutablePath: join(root, 'node')
      }),
      installBundle: async () => 'uploaded' as const,
      readBuildHash: async () => 'h'.repeat(64)
    }

    const basePreflight = {
      type: 'orca_profile_state_ready' as const,
      nonce: 'n',
      runtime: 'node' as const,
      runtimeVersion: '22.14.0',
      artifactVersion: '0.1.0+333333333333',
      sqliteVersion: '3.45.0',
      revision: 1,
      daemonProtocol: { protocolVersion: 12, previousProtocolVersions: [11] }
    }

    // Idle supervised daemon (protocol 10) + candidate supporting only protocol 12: succeeds when liveSessions === 0.
    const staged = await stageAndPreflightOrcadRelease({
      ...baseStageOpts,
      preflight: async () => ({
        ...basePreflight,
        liveDaemonProtocols: [10]
      }),
      collectTerminalCensus: async () => ({
        liveSessions: 0,
        startedSinceActivation: 0,
        daemonProtocolVersion: null,
        daemonProtocolVersions: [],
        inProcessSessions: 0
      })
    })
    expect(staged.fullVersion).toBe('0.1.0+333333333333')

    // With an active terminal on protocol 10, the same 2-gen jump is refused cleanly.
    await expect(
      stageAndPreflightOrcadRelease({
        ...baseStageOpts,
        preflight: async () => ({
          ...basePreflight,
          liveDaemonProtocols: [10]
        }),
        collectTerminalCensus: async () => ({
          liveSessions: 1,
          startedSinceActivation: 0,
          daemonProtocolVersion: 10,
          daemonProtocolVersions: [10],
          inProcessSessions: 0
        })
      })
    ).rejects.toThrow(/Close active terminals/)

    // Unverifiable daemon crossing when liveSessions > 0 is also refused rather than silently skipped.
    await expect(
      stageAndPreflightOrcadRelease({
        ...baseStageOpts,
        preflight: async () => ({
          ...basePreflight,
          liveDaemonProtocols: null
        }),
        collectTerminalCensus: async () => ({
          liveSessions: 1,
          startedSinceActivation: 0,
          daemonProtocolVersion: null,
          inProcessSessions: 0
        })
      })
    ).rejects.toThrow(/Cannot verify/)

    // Degraded server with in-process terminals is refused even when daemon protocol is compatible.
    await expect(
      stageAndPreflightOrcadRelease({
        ...baseStageOpts,
        preflight: async () => ({
          ...basePreflight,
          liveDaemonProtocols: [12]
        }),
        collectTerminalCensus: async () => ({
          liveSessions: 2,
          startedSinceActivation: 0,
          daemonProtocolVersion: 12,
          daemonProtocolVersions: [12],
          inProcessSessions: 1
        })
      })
    ).rejects.toThrow(/inside the orcad process/)
  })

  it('re-checks terminal census in install() right before shutdown and refuses live in-process sessions opened after download', async () => {
    const root = await makeTempDir('orca-updater-install-census-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    const { installRoot } = await createStandaloneTarballFixture(root)
    const release = {
      tag: 'v1.4.300',
      version: '1.4.300',
      assetName: 'orca-server-linux-x64.tar.gz',
      tarballUrl: 'https://example.invalid/orca.tar.gz',
      expectedSha256: 'a'.repeat(64)
    }

    let inProcessSessions = 0
    let shutdownCalls = 0
    const controller = await createOrcadRemoteUpdaterController({
      userDataPath,
      installRoot,
      supervised: true,
      managedActivationRoot: false,
      appImagePath: false,
      platform: 'linux',
      arch: 'x64',
      getAppVersion: () => '1.4.290',
      getShutdownTrigger: () => () => {
        shutdownCalls += 1
        return true
      },
      resolveRelease: async () => ({ available: true, release }),
      isSlotComplete: async () => true,
      gcUnpinnedSlots: async () => undefined,
      collectTerminalCensus: async () => ({
        liveSessions: inProcessSessions,
        startedSinceActivation: 0,
        daemonProtocolVersion: null,
        daemonProtocolVersions: [],
        inProcessSessions
      }),
      stageRelease: async () => ({
        fullVersion: '0.1.0+abcdef123456',
        appVersion: '1.4.300',
        buildHash: 'c'.repeat(64),
        remoteDir: join(userDataPath, '.orca-remote', 'orcad-0.1.0+abcdef123456'),
        daemonProtocol: { protocolVersion: 12, previousProtocolVersions: [11] },
        liveDaemonProtocols: []
      })
    })

    controller.adapter.check('rt-1')
    await vi.waitFor(async () => {
      expect((await controller.adapter.getSnapshot('rt-1')).status.state).toBe('available')
    })
    controller.adapter.download('rt-1')
    await vi.waitFor(async () => {
      expect((await controller.adapter.getSnapshot('rt-1')).status.state).toBe('downloaded')
    })

    // An in-process terminal opens after download completes: install() must refuse and not shut down.
    inProcessSessions = 1
    await expect(controller.adapter.install('rt-1')).rejects.toThrow(/inside the orcad process/)
    expect(shutdownCalls).toBe(0)

    // Missing candidate daemon protocol must block when live daemon terminals exist, but allow when none are open.
    await expect(
      assertOrcadTerminalRestartSafe({
        targetVersion: '1.4.200',
        candidateDaemonProtocol: null,
        hostDaemonProtocols: [67],
        collectTerminalCensus: async () => ({
          liveSessions: 2,
          startedSinceActivation: 0,
          daemonProtocolVersion: 67,
          daemonProtocolVersions: [67],
          inProcessSessions: 0
        })
      })
    ).rejects.toThrow(/Cannot verify whether active terminal sessions would survive/)
    await expect(
      assertOrcadTerminalRestartSafe({
        targetVersion: '1.4.200',
        candidateDaemonProtocol: null,
        hostDaemonProtocols: [67],
        collectTerminalCensus: async () => ({
          liveSessions: 0,
          startedSinceActivation: 0,
          daemonProtocolVersion: 67,
          daemonProtocolVersions: [67],
          inProcessSessions: 0
        })
      })
    ).resolves.toBeUndefined()

    // Once the in-process terminal closes, retrying install() succeeds without re-downloading.
    inProcessSessions = 0
    const accepted = await controller.adapter.install('rt-1')
    expect(accepted.accepted).toBe(true)
    await vi.waitFor(() => {
      expect(shutdownCalls).toBe(1)
    })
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
        failedAt: '2026-11-30T00:00:00.000Z'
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

  it('advertises updater.pinned-version.v1 only when orcad updater is enabled and enforces expectedVersion on install', async () => {
    const root = await makeTempDir('orca-updater-pinned-')
    const userDataPath = join(root, 'profile')
    await mkdir(userDataPath, { recursive: true })
    const { installRoot } = await createStandaloneTarballFixture(root)

    const runtime = new OrcaRuntimeService(null)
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

    // Unsupervised orcad advertises neither remote-control nor pinned-version capabilities.
    try {
      expect(await configureOrcadRemoteUpdater({ ...baseOpts, supervised: false })).toBe(false)
      const unsupervisedCaps = runtime.getStatus().capabilities ?? []
      expect(unsupervisedCaps).not.toContain(REMOTE_SERVER_UPDATE_CAPABILITY)
      expect(unsupervisedCaps).not.toContain(REMOTE_SERVER_UPDATE_PINNED_CAPABILITY)

      // Supervised standalone orcad advertises both capabilities.
      expect(await configureOrcadRemoteUpdater(baseOpts)).toBe(true)
      const supervisedCaps = runtime.getStatus().capabilities ?? []
      expect(supervisedCaps).toContain(REMOTE_SERVER_UPDATE_CAPABILITY)
      expect(supervisedCaps).toContain(REMOTE_SERVER_UPDATE_PINNED_CAPABILITY)
    } finally {
      await configureOrcadRemoteUpdater({ ...baseOpts, supervised: false })
    }

    // Pinned check/install behavior: refuse mismatched or swapped staged version with remote_update_version_mismatch.
    let shutdownCalls = 0
    const controller = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      getShutdownTrigger: () => () => {
        shutdownCalls += 1
        return true
      },
      resolveRelease: async ({ targetTag }) => {
        const version = (targetTag ?? 'v1.4.300').replace(/^v/i, '')
        return {
          available: true,
          release: {
            tag: `v${version}`,
            version,
            assetName: 'orca-server-linux-x64.tar.gz',
            tarballUrl: `https://example.invalid/${version}.tar.gz`,
            expectedSha256: 'a'.repeat(64)
          }
        }
      },
      isSlotComplete: async () => true,
      gcUnpinnedSlots: async () => undefined,
      collectTerminalCensus: async () => ({
        liveSessions: 0,
        startedSinceActivation: 0,
        daemonProtocolVersion: null,
        daemonProtocolVersions: [],
        inProcessSessions: 0
      }),
      stageRelease: async ({ release }) => ({
        fullVersion: `0.1.0+${release.version.replaceAll('.', '')}000000`,
        appVersion: release.version,
        buildHash: 'c'.repeat(64),
        remoteDir: join(userDataPath, '.orca-remote', `orcad-0.1.0+${release.version}`),
        daemonProtocol: { protocolVersion: 12, previousProtocolVersions: [11] },
        liveDaemonProtocols: []
      })
    })

    const unsupervisedController = await createOrcadRemoteUpdaterController({
      ...baseOpts,
      supervised: false
    })
    expect(
      (await unsupervisedController.adapter.getSnapshot('rt-1')).pinnedVersionSupported
    ).toBeUndefined()

    const firstCheck = await controller.adapter.check('rt-1', { targetTag: 'v1.4.300' })
    expect(firstCheck.pinnedVersion).toBe('1.4.300')
    expect(firstCheck.pinnedVersionSupported).toBe(true)
    await vi.waitFor(async () => {
      expect((await controller.adapter.getSnapshot('rt-1')).status).toEqual({
        state: 'available',
        version: '1.4.300',
        changelog: null
      })
    })
    await controller.adapter.download('rt-1')
    await vi.waitFor(async () => {
      expect((await controller.adapter.getSnapshot('rt-1')).status).toEqual({
        state: 'downloaded',
        version: '1.4.300'
      })
    })

    // Second client swaps the staged version to 1.4.301 before first client installs 1.4.300.
    const secondCheck = await controller.adapter.check('rt-1', { targetTag: 'v1.4.301' })
    expect(secondCheck.pinnedVersion).toBe('1.4.301')
    await vi.waitFor(async () => {
      expect((await controller.adapter.getSnapshot('rt-1')).status).toEqual({
        state: 'available',
        version: '1.4.301',
        changelog: null
      })
    })
    await controller.adapter.download('rt-1')
    await vi.waitFor(async () => {
      expect((await controller.adapter.getSnapshot('rt-1')).status).toEqual({
        state: 'downloaded',
        version: '1.4.301'
      })
    })

    await expect(
      controller.adapter.install('rt-1', { expectedVersion: '1.4.300' })
    ).rejects.toThrow('remote_update_version_mismatch')
    await expect(controller.adapter.install('rt-1', { expectedVersion: '   ' })).rejects.toThrow(
      'remote_update_version_mismatch'
    )
    await expect(
      controller.adapter.install('rt-1', { expectedVersion: 'v1.4.301' })
    ).rejects.toThrow('remote_update_version_mismatch')

    // Refusal preserves downloaded state, writes no pending activation, and does not shut down.
    expect((await controller.adapter.getSnapshot('rt-1')).status).toEqual({
      state: 'downloaded',
      version: '1.4.301'
    })
    expect(existsSync(orcadPendingActivationPath(userDataPath))).toBe(false)
    expect(shutdownCalls).toBe(0)

    // Matching expectedVersion succeeds and arms shutdown.
    const accepted = await controller.adapter.install('rt-1', { expectedVersion: '1.4.301' })
    expect(accepted).toEqual({
      accepted: true,
      fromVersion: '1.4.290',
      targetVersion: '1.4.301',
      runtimeId: 'rt-1'
    })
    expect(existsSync(orcadPendingActivationPath(userDataPath))).toBe(true)
    await vi.waitFor(() => {
      expect(shutdownCalls).toBe(1)
    })
  })
})
