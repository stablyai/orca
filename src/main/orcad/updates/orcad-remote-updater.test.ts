import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { createOrcadRemoteUpdaterController } from './orcad-remote-updater'
import type { OrcadRemoteUpdaterSetupOptions } from './orcad-remote-updater-eligibility'
import type { StagedOrcadCandidate } from './orcad-remote-updater-staging'

const cleanups: (() => Promise<void>)[] = []
afterEach(async () => {
  await Promise.all(cleanups.splice(0).map((cleanup) => cleanup()))
})

const NO_TERMINALS: OrcadTerminalCensus = {
  liveSessions: 0,
  startedSinceActivation: 0,
  daemonProtocolVersion: null,
  inProcessSessions: 0
}
const CANDIDATE: StagedOrcadCandidate = {
  fullVersion: '0.1.0+aaaaaaaaaaaa',
  appVersion: '1.4.301',
  buildHash: '0123456789abcdef',
  remoteDir: '/unused',
  daemonProtocol: { protocolVersion: 67, previousProtocolVersions: [66] },
  liveDaemonProtocols: []
}

/** A server on 1.4.300 that is offered 1.4.301. */
async function makeServer(overrides: Partial<OrcadRemoteUpdaterSetupOptions> = {}) {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orcad-updater-'))
  cleanups.push(() => rm(userDataPath, { recursive: true, force: true }))
  const host: {
    census: OrcadTerminalCensus
    stops: string[]
    censusCount: number
  } = { census: NO_TERMINALS, stops: [], censusCount: 0 }
  const updater = await createOrcadRemoteUpdaterController({
    arch: 'x64',
    userDataPath,
    installRoot: join(userDataPath, 'base', 'orcad'),
    getShutdownTrigger: () => (reason) => host.stops.push(reason) > 0,
    getAppVersion: () => '1.4.300',
    resolveRelease: async ({ targetTag }) => ({
      available: true,
      release: {
        tag: targetTag ?? 'v1.4.301',
        version: (targetTag ?? 'v1.4.301').slice(1),
        assetName: 'orca-server-linux-x64.tar.gz',
        tarballUrl: 'https://example.invalid/orca-server-linux-x64.tar.gz',
        expectedSha256: 'a'.repeat(64)
      }
    }),
    stageRelease: async ({ release }) => ({ ...CANDIDATE, appVersion: release.version }),
    gcUnpinnedSlots: async () => ({ state: 'collected' }),
    isSlotComplete: async () => true,
    collectTerminalCensus: async () => {
      host.censusCount += 1
      return host.census
    },
    ...overrides
  })
  const state = (): string => updater.getSnapshot('runtime').status.state
  return {
    userDataPath,
    host,
    updater,
    state,
    async download(targetTag?: string): Promise<void> {
      await updater.check('runtime', targetTag ? { targetTag } : undefined)
      await vi.waitFor(() => expect(state()).toBe('available'))
      await updater.download('runtime')
      await vi.waitFor(() => expect(state()).toBe('downloaded'))
    }
  }
}

describe('checking again after a download', () => {
  const release = (version: string, expectedSha256: string) => ({
    tag: `v${version}`,
    version,
    assetName: 'orca-server-linux-x64.tar.gz',
    tarballUrl: `https://example.invalid/v${version}/orca-server-linux-x64.tar.gz`,
    expectedSha256
  })
  const serverOffering = async (first: ReturnType<typeof release>) => {
    const published = { release: first, probeSlot: async (): Promise<boolean> => true }
    const server = await makeServer({
      resolveRelease: async () => ({ available: true, release: published.release }),
      isSlotComplete: () => published.probeSlot()
    })
    await server.download()
    return { ...server, published }
  }
  type Published = Awaited<ReturnType<typeof serverOffering>>['published']

  it('keeps the downloaded build when the same release is found again', async () => {
    const server = await serverOffering(release('1.4.301', 'a'.repeat(64)))

    server.updater.check('runtime')
    await vi.waitFor(() => expect(server.state()).not.toBe('checking'))

    expect(server.updater.getSnapshot('runtime').status).toEqual({
      state: 'downloaded',
      version: '1.4.301'
    })
  })

  it('publishes no answer for a check the host stopped during its slot probe', async () => {
    const server = await serverOffering(release('1.4.301', 'a'.repeat(64)))
    const probe = Promise.withResolvers<boolean>()
    const probing = Promise.withResolvers<void>()
    server.published.probeSlot = () => {
      probing.resolve()
      return probe.promise
    }

    server.updater.check('runtime')
    await probing.promise
    const closed = server.updater.close()
    probe.resolve(false)
    await closed

    expect(server.updater.getSnapshot('runtime').status).toMatchObject({
      state: 'error',
      message: expect.stringMatching(/stopping/)
    })
  })

  it('publishes downloaded and available before slot collection finishes, and joins the owned collector on host stop', async () => {
    const collectingDownload = Promise.withResolvers<void>()
    const finishDownloadGc = Promise.withResolvers<{ state: 'collected' }>()
    const collectingCheck = Promise.withResolvers<void>()
    let checkSignal: AbortSignal | undefined
    const finishCheckGc = Promise.withResolvers<{ state: 'collected' }>()
    const published = { release: release('1.4.301', 'a'.repeat(64)) }
    const server = await makeServer({
      resolveRelease: async () => ({ available: true, release: published.release }),
      gcUnpinnedSlots: ({ keepSlotDirs, signal }) => {
        if (keepSlotDirs?.length) {
          collectingDownload.resolve()
          return finishDownloadGc.promise
        }
        checkSignal = signal
        collectingCheck.resolve()
        return finishCheckGc.promise
      }
    })

    await server.updater.check('runtime')
    await vi.waitFor(() => expect(server.state()).toBe('available'))
    server.updater.download('runtime')
    await collectingDownload.promise
    // Status is already downloaded while collection is still held open.
    expect(server.updater.getSnapshot('runtime').status).toEqual({
      state: 'downloaded',
      version: '1.4.301'
    })
    finishDownloadGc.resolve({ state: 'collected' })

    published.release = release('1.4.302', 'b'.repeat(64))
    server.updater.check('runtime')
    await collectingCheck.promise
    // Status is already available while superseded-slot collection is still held open.
    expect(server.updater.getSnapshot('runtime').status).toEqual({
      state: 'available',
      version: '1.4.302',
      changelog: null
    })

    let closeDone = false
    const closed = server.updater.close().then(() => {
      closeDone = true
    })
    await new Promise((resolve) => setImmediate(resolve))
    expect(checkSignal?.aborted).toBe(true)
    expect(closeDone).toBe(false)
    finishCheckGc.resolve({ state: 'collected' })
    await closed
    expect(closeDone).toBe(true)
  })

  it('collects superseded slots across ten consecutive downloads without cancelling or overlapping collection', async () => {
    const slots = new Set<string>()
    let currentVersion = 1
    let activeCollections = 0
    let maxConcurrentCollections = 0
    let cancelledCollections = 0
    const gc: { release: (() => void) | null } = { release: null }
    const server = await makeServer({
      resolveRelease: async () => ({
        available: true,
        release: release(`1.4.${300 + currentVersion}`, `${currentVersion}`.padStart(64, '0'))
      }),
      stageRelease: async ({ release: target }) => {
        const remoteDir = `/slots/${target.version}`
        slots.add(remoteDir)
        return { ...CANDIDATE, appVersion: target.version, remoteDir }
      },
      gcUnpinnedSlots: async ({ keepSlotDirs, signal }) => {
        activeCollections += 1
        maxConcurrentCollections = Math.max(maxConcurrentCollections, activeCollections)
        try {
          await new Promise<void>((resolve) => {
            gc.release = resolve
          })
          if (signal?.aborted) {
            cancelledCollections += 1
            return { state: 'blocked', reason: 'aborted' }
          }
          const keep = new Set(keepSlotDirs ?? [])
          for (const dir of slots) {
            if (!keep.has(dir)) {
              slots.delete(dir)
            }
          }
          return { state: 'collected' }
        } finally {
          activeCollections -= 1
        }
      }
    })

    for (currentVersion = 1; currentVersion <= 10; currentVersion += 1) {
      await server.updater.check('runtime')
      await vi.waitFor(() => expect(server.state()).toBe('available'))
      // Release the previous download's held collection only after the next check has already answered.
      gc.release?.()
      gc.release = null
      await server.updater.download('runtime')
      await vi.waitFor(() => expect(server.state()).toBe('downloaded'))
      await vi.waitFor(() => expect(gc.release).not.toBeNull())
    }
    gc.release?.()
    await vi.waitFor(() => expect([...slots]).toEqual(['/slots/1.4.310']))
    expect(cancelledCollections).toBe(0)
    expect(maxConcurrentCollections).toBe(1)
  })

  it('offers and downloads the version it resolved, whatever the resolver does to that object later', async () => {
    const published = { release: release('1.4.301', 'a'.repeat(64)), probeSlot: async () => true }
    const probe = Promise.withResolvers<boolean>()
    const probing = Promise.withResolvers<void>()
    const server = await makeServer({
      resolveRelease: async () => ({ available: true, release: published.release }),
      isSlotComplete: () => published.probeSlot()
    })
    await server.download()
    published.probeSlot = () => {
      probing.resolve()
      return probe.promise
    }

    server.updater.check('runtime')
    await probing.promise
    published.release.version = '1.4.302'
    probe.resolve(false)
    await vi.waitFor(() => expect(server.state()).toBe('available'))

    expect(server.updater.getSnapshot('runtime').status).toMatchObject({ version: '1.4.301' })
  })

  it.each<[string, (published: Published) => void]>([
    [
      'the same version republished with other bytes',
      (published) => (published.release = release('1.4.301', 'b'.repeat(64)))
    ],
    [
      'another version that lists the same checksum',
      (published) => (published.release = release('1.4.302', 'a'.repeat(64)))
    ],
    [
      'a checksum changed on the release object the resolver handed out before',
      (published) => (published.release.expectedSha256 = 'b'.repeat(64))
    ],
    [
      'the same release once its slot is gone',
      (published) => (published.probeSlot = async () => false)
    ],
    [
      'the same release when its slot cannot be probed',
      (published) => (published.probeSlot = () => Promise.reject(new Error('probe failed')))
    ]
  ])('discards the downloaded build for %s', async (_name, change) => {
    const server = await serverOffering(release('1.4.301', 'a'.repeat(64)))
    change(server.published)

    server.updater.check('runtime')
    await vi.waitFor(() => expect(server.state()).not.toBe('checking'))

    expect(server.updater.getSnapshot('runtime').status).toMatchObject({
      state: 'available',
      version: server.published.release.version
    })
  })
})

describe('operation ownership', () => {
  it.each(['the download', 'the collection after staging'] as const)(
    'host shutdown cancels %s and returns only once it has stopped',
    async (blocked) => {
      const order: string[] = []
      const untilCancelled = (signal: AbortSignal | undefined, step: string): Promise<never> =>
        new Promise((_resolve, reject) => {
          order.push(`${step} running`)
          signal?.addEventListener('abort', () => {
            // The work needs a moment to unwind after it is told to stop.
            setTimeout(() => {
              order.push(`${step} stopped`)
              reject(signal.reason)
            }, 20)
          })
        })
      const server = await makeServer(
        blocked === 'the download'
          ? {
              // The real staging entry, so the signal has to travel through it.
              stageRelease: undefined,
              downloadRelease: ({ signal }) => untilCancelled(signal, 'work')
            }
          : { gcUnpinnedSlots: ({ signal }) => untilCancelled(signal, 'work') }
      )
      await server.updater.check('runtime')
      await vi.waitFor(() => expect(server.state()).toBe('available'))
      await server.updater.download('runtime')
      await vi.waitFor(() => expect(order).toEqual(['work running']))

      await server.updater.close()
      order.push('host stopped')

      expect(order).toEqual(['work running', 'work stopped', 'host stopped'])
      expect(() => server.updater.check('runtime')).toThrow(/stopping/)
      expect(() => server.updater.download('runtime')).toThrow(/stopping/)
    }
  )
})
