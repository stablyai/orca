import { mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Writable } from 'node:stream'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import { streamAndHashDownload } from './orcad-release-archive'
import { createOrcadRemoteUpdaterController } from './orcad-remote-updater'
import {
  gcStandaloneOrcadSlots,
  stageAndPreflightOrcadRelease
} from './orcad-remote-updater-staging'

const tempDirs: string[] = []

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix))
  tempDirs.push(dir)
  return dir
}

afterEach(async () => {
  while (tempDirs.length > 0) {
    await rm(tempDirs.pop()!, { recursive: true, force: true })
  }
})

async function createStandaloneBase(root: string): Promise<{ installRoot: string }> {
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

describe('orcad remote updater performance contracts', () => {
  it('cleans up N and 10N rejected and superseded slots while keeping pinned slots intact', async () => {
    for (const count of [10, 100]) {
      const root = await makeTempDir(`orca-slot-gc-${count}-`)
      const userDataPath = join(root, 'profile')
      const remoteRoot = join(userDataPath, '.orca-remote')
      const { installRoot } = await createStandaloneBase(root)
      await mkdir(join(remoteRoot, 'orcad-0.1.0+aaaa00000001'), { recursive: true })
      await mkdir(join(remoteRoot, 'orcad-0.1.0+aaaa00000002'), { recursive: true })
      const pinned = new Set(['orcad-0.1.0+aaaa00000001', 'orcad-0.1.0+aaaa00000002'])
      const host = getRemoteHostPlatform('linux-x64')

      const gcMock = async ({ keepSlotDir }: { keepSlotDir?: string | null }): Promise<void> => {
        const entries = await readdir(remoteRoot)
        for (const name of entries) {
          if (!name.startsWith('orcad-')) {
            continue
          }
          const full = join(remoteRoot, name)
          if (pinned.has(name) || (keepSlotDir && full === keepSlotDir)) {
            continue
          }
          await rm(full, { recursive: true, force: true })
        }
      }

      for (let i = 0; i < count; i += 1) {
        const suffix = i.toString(16).padStart(12, '0')
        const fullVersion = `0.1.0+${suffix}`
        const slotDir = join(remoteRoot, `orcad-${fullVersion}`)
        const stageDir = join(remoteRoot, `.staging-rej-${i}`)
        await mkdir(stageDir, { recursive: true })
        await expect(
          stageAndPreflightOrcadRelease({
            userDataPath,
            installRoot,
            arch: 'x64',
            host,
            release: {
              tag: `v1.4.${300 + i}`,
              version: `1.4.${300 + i}`,
              assetName: 'orca-server-linux-x64.tar.gz',
              tarballUrl: 'https://example.invalid/orca.tar.gz',
              expectedSha256: 'a'.repeat(64)
            },
            onPercent: () => undefined,
            gcUnpinnedSlots: gcMock,
            downloadRelease: async () => ({
              stagingDir: stageDir,
              topDir: stageDir,
              orcadDir: stageDir,
              appVersion: `1.4.${300 + i}`,
              fullVersion,
              nodeVersion: '22.14.0',
              nodeSha256: 'b'.repeat(64),
              bundledNodeExecutablePath: join(stageDir, 'node')
            }),
            installBundle: async () => {
              await mkdir(slotDir, { recursive: true })
              return 'uploaded' as const
            },
            preflight: async () => {
              throw new Error('simulated preflight rejection')
            }
          })
        ).rejects.toThrow(/simulated preflight rejection/)
      }

      const remaining = (await readdir(remoteRoot)).sort()
      expect(remaining).toEqual(['orcad-0.1.0+aaaa00000001', 'orcad-0.1.0+aaaa00000002'])
    }

    // Real gcStandaloneOrcadSlots removes unpinned rejected/superseded slots while keeping active/previous pins.
    const realRoot = await makeTempDir('orca-real-gc-')
    const realUserData = join(realRoot, 'profile')
    const realRemote = join(realUserData, '.orca-remote')
    const { installRoot: realBase } = await createStandaloneBase(realRoot)
    const activeVer = '0.1.0+aaaa00000001'
    const prevVer = '0.1.0+aaaa00000002'
    const deadVer = '0.1.0+dead00000003'
    for (const ver of [activeVer, prevVer, deadVer]) {
      await mkdir(join(realRemote, `orcad-${ver}`), { recursive: true })
      await writeFile(join(realRemote, `orcad-${ver}`, '.install-complete'), '')
    }
    await writeFile(
      join(realRemote, 'orcad-active.json'),
      JSON.stringify({
        schemaVersion: 1,
        active: activeVer,
        previous: prevVer,
        activatedAt: '2026-11-30T00:00:00.000Z'
      })
    )
    await gcStandaloneOrcadSlots({
      userDataPath: realUserData,
      host: getRemoteHostPlatform('linux-x64'),
      installRoot: realBase,
      keepSlotDir: null
    })
    const afterRealGc = (await readdir(realRemote))
      .filter((name) => name.startsWith('orcad-'))
      .sort()
    expect(afterRealGc).toEqual([`orcad-${activeVer}`, `orcad-${prevVer}`, 'orcad-active.json'])

    // Real gcStandaloneOrcadSlots also removes unlocked incomplete mid-copy dirs while keeping active-locked installs.
    for (let i = 0; i < 10; i += 1) {
      const partialVer = `0.1.0+baad${i.toString(16).padStart(8, '0')}`
      const partialDir = join(realRemote, `orcad-${partialVer}`)
      await mkdir(partialDir, { recursive: true })
      await writeFile(join(partialDir, 'partial.bin'), 'incomplete copy')
    }
    const lockedPartialVer = '0.1.0+10cc00000001'
    const lockedPartialDir = join(realRemote, `orcad-${lockedPartialVer}`)
    await mkdir(join(lockedPartialDir, RELAY_INSTALL_LOCK_NAME), { recursive: true })
    await writeFile(join(lockedPartialDir, 'partial.bin'), 'in-progress copy')
    await gcStandaloneOrcadSlots({
      userDataPath: realUserData,
      host: getRemoteHostPlatform('linux-x64'),
      installRoot: realBase,
      keepSlotDir: null
    })
    const afterPartialGc = (await readdir(realRemote))
      .filter((name) => name.startsWith('orcad-'))
      .sort()
    expect(afterPartialGc).toEqual([
      `orcad-${lockedPartialVer}`,
      `orcad-${activeVer}`,
      `orcad-${prevVer}`,
      'orcad-active.json'
    ])
  })

  it('retires superseded un-installed downloads across controller restarts at N and 10N', async () => {
    for (const count of [10, 100]) {
      const root = await makeTempDir(`orca-restart-supersede-${count}-`)
      const userDataPath = join(root, 'profile')
      const remoteRoot = join(userDataPath, '.orca-remote')
      await mkdir(remoteRoot, { recursive: true })
      const { installRoot } = await createStandaloneBase(root)

      const gcMock = async ({ keepSlotDir }: { keepSlotDir?: string | null }): Promise<void> => {
        const entries = await readdir(remoteRoot)
        for (const name of entries) {
          if (!name.startsWith('orcad-')) {
            continue
          }
          const full = join(remoteRoot, name)
          if (keepSlotDir && full === keepSlotDir) {
            continue
          }
          await rm(full, { recursive: true, force: true })
        }
      }

      for (let i = 0; i < count; i += 1) {
        const suffix = i.toString(16).padStart(12, '0')
        const fullVersion = `0.1.0+${suffix}`
        const slotDir = join(remoteRoot, `orcad-${fullVersion}`)
        const release = {
          tag: `v1.4.${300 + i}`,
          version: `1.4.${300 + i}`,
          assetName: 'orca-server-linux-x64.tar.gz',
          tarballUrl: 'https://example.invalid/orca.tar.gz',
          expectedSha256: 'a'.repeat(64)
        }
        // Fresh controller each iteration simulates service restart without installing.
        const controller = await createOrcadRemoteUpdaterController({
          userDataPath,
          installRoot,
          supervised: true,
          managedActivationRoot: false,
          appImagePath: false,
          platform: 'linux',
          arch: 'x64',
          getAppVersion: () => '1.4.290',
          getShutdownTrigger: () => null,
          resolveRelease: async () => ({ available: true, release }),
          gcUnpinnedSlots: gcMock,
          stageRelease: async () => {
            await mkdir(slotDir, { recursive: true })
            return {
              fullVersion,
              appVersion: release.version,
              buildHash: 'c'.repeat(64),
              remoteDir: slotDir,
              daemonProtocol: { protocolVersion: 67, previousProtocolVersions: [66] },
              liveDaemonProtocols: []
            }
          }
        })
        controller.adapter.check(`rt-${i}`)
        await vi.waitFor(
          async () => {
            expect((await controller.adapter.getSnapshot(`rt-${i}`)).status.state).toBe('available')
          },
          { interval: 2 }
        )
        controller.adapter.download(`rt-${i}`)
        await vi.waitFor(
          async () => {
            expect((await controller.adapter.getSnapshot(`rt-${i}`)).status.state).toBe(
              'downloaded'
            )
          },
          { interval: 2 }
        )
      }

      const slots = (await readdir(remoteRoot)).filter((name) => name.startsWith('orcad-'))
      expect(slots).toHaveLength(1)
    }
  })

  it('admits only one install across N and 10N concurrent requests', async () => {
    for (const concurrency of [10, 100]) {
      const root = await makeTempDir(`orca-concurrent-install-${concurrency}-`)
      const userDataPath = join(root, 'profile')
      await mkdir(userDataPath, { recursive: true })
      const { installRoot } = await createStandaloneBase(root)

      let completenessProbes = 0
      let shutdownTriggers = 0
      const probeGateControl: { release: (() => void) | null } = { release: null }
      const probeGate = new Promise<void>((resolve) => {
        probeGateControl.release = resolve
      })
      const release = {
        tag: 'v1.4.300',
        version: '1.4.300',
        assetName: 'orca-server-linux-x64.tar.gz',
        tarballUrl: 'https://example.invalid/orca.tar.gz',
        expectedSha256: 'a'.repeat(64)
      }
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
          shutdownTriggers += 1
          return true
        },
        resolveRelease: async () => ({ available: true, release }),
        stageRelease: async () => ({
          fullVersion: '0.1.0+abcdef123456',
          appVersion: '1.4.300',
          buildHash: 'c'.repeat(64),
          remoteDir: join(userDataPath, '.orca-remote', 'orcad-0.1.0+abcdef123456'),
          daemonProtocol: { protocolVersion: 67, previousProtocolVersions: [66] },
          liveDaemonProtocols: []
        }),
        collectTerminalCensus: async () => ({
          liveSessions: 0,
          startedSinceActivation: 0,
          daemonProtocolVersion: null,
          daemonProtocolVersions: [],
          inProcessSessions: 0
        }),
        gcUnpinnedSlots: async () => undefined,
        isSlotComplete: async () => {
          completenessProbes += 1
          await probeGate
          return true
        }
      })

      controller.adapter.check('rt-1')
      await vi.waitFor(async () => {
        expect((await controller.adapter.getSnapshot('rt-1')).status.state).toBe('available')
      })
      controller.adapter.download('rt-1')
      await vi.waitFor(async () => {
        expect((await controller.adapter.getSnapshot('rt-1')).status.state).toBe('downloaded')
      })

      const settledPromise = Promise.allSettled(
        Array.from({ length: concurrency }, () => controller.adapter.install('rt-1'))
      )
      await vi.waitFor(() => {
        expect(completenessProbes).toBe(1)
      })
      probeGateControl.release?.()
      const results = await settledPromise
      const fulfilled = results.filter((entry) => entry.status === 'fulfilled')
      const rejected = results.filter((entry) => entry.status === 'rejected')
      expect(fulfilled).toHaveLength(1)
      expect(rejected).toHaveLength(concurrency - 1)
      expect(completenessProbes).toBe(1)
      await vi.waitFor(() => {
        expect(shutdownTriggers).toBe(1)
      })
    }
  })

  it('keeps constant error listener count across N and 10N backpressure drains', async () => {
    for (const chunks of [10, 100]) {
      let maxErrorListeners = 0
      const backpressured = new Writable({
        highWaterMark: 1,
        write(_chunk, _enc, cb) {
          maxErrorListeners = Math.max(maxErrorListeners, backpressured.listenerCount('error'))
          queueMicrotask(() => cb())
        }
      })
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < chunks; i += 1) {
            controller.enqueue(new Uint8Array([i & 0xff, 1, 2, 3]))
          }
          controller.close()
        }
      })
      const digest = await streamAndHashDownload(new Response(body), '/dev/null', {
        fileStream: backpressured
      })
      expect(digest).toMatch(/^[a-f0-9]{64}$/)
      expect(maxErrorListeners).toBeLessThanOrEqual(2)
      expect(backpressured.listenerCount('error')).toBe(0)
    }
  })
})
