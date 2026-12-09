import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { orcadPendingActivationPath } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import type { LiveDaemonGeneration } from '../../daemon/launch/daemon-generation-liveness'
import {
  TerminalUpdateAdmission,
  TerminalUpdateAdmissionClosedError
} from '../../runtime/terminal/stop/terminal-update-admission'
import { bindOrcadStopTerminalAdmission } from '../host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { createOrcadRemoteUpdaterController } from './orcad-remote-updater'
import {
  writePendingOrcadActivationIntent,
  type OrcadRemoteUpdaterSetupOptions
} from './orcad-remote-updater-eligibility'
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
const CHECK_PIN = { targetTag: 'v1.4.301' }
const INSTALL_PIN = { expectedVersion: '1.4.301' }
const CANDIDATE: StagedOrcadCandidate = {
  fullVersion: '0.1.0+aaaaaaaaaaaa',
  appVersion: '1.4.301',
  buildHash: '0123456789abcdef',
  remoteDir: '/unused',
  daemonProtocol: { protocolVersion: 67, previousProtocolVersions: [66] },
  liveDaemonProtocols: []
}

/** A server on 1.4.300 that is offered 1.4.301, with the real terminal gate and a real intent file. */
async function makeServer(overrides: Partial<OrcadRemoteUpdaterSetupOptions> = {}) {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orcad-updater-'))
  cleanups.push(() => rm(userDataPath, { recursive: true, force: true }))
  const admission = new TerminalUpdateAdmission(async () => [])
  bindOrcadStopTerminalAdmission(admission)
  const host: {
    census: OrcadTerminalCensus
    generations: LiveDaemonGeneration[] | null
    stops: string[]
    censusCount: number
    generationScans: number
  } = { census: NO_TERMINALS, generations: [], stops: [], censusCount: 0, generationScans: 0 }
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
    listDaemonGenerations: async () => {
      host.generationScans += 1
      return host.generations
    },
    shutdownDelayMs: 0,
    ...overrides
  })
  const state = (): string => updater.getSnapshot('runtime').status.state
  return {
    userDataPath,
    admission,
    host,
    updater,
    state,
    async expectOpenToTerminals(): Promise<void> {
      const admitted = await admission.admit(undefined)
      expect(admitted.attachOnly).toBe(false)
      admitted.release()
    },
    intentPath: orcadPendingActivationPath(userDataPath),
    async download(): Promise<void> {
      updater.check('runtime', CHECK_PIN)
      await vi.waitFor(() => expect(state()).toBe('available'))
      await updater.download('runtime')
      await vi.waitFor(() => expect(state()).toBe('downloaded'))
    }
  }
}

describe('terminal admission across an install', () => {
  it('waits for a terminal that was already starting, counts it, and refuses the install', async () => {
    const server = await makeServer()
    await server.download()
    const starting = await server.admission.admit(undefined)

    const installing = server.updater.install('runtime', INSTALL_PIN)
    const refusal = expect(installing).rejects.toThrow(/inside the orcad process/)
    // Nothing is counted while the spawn admitted before the close is still starting.
    await new Promise((resolve) => setImmediate(resolve))
    expect(server.host.censusCount).toBe(0)
    // It falls back to an in-process terminal, which a restart would end.
    server.host.census = { ...NO_TERMINALS, inProcessSessions: 1 }
    starting.release()
    await refusal

    expect(existsSync(server.intentPath)).toBe(false)
    expect(server.host.stops).toEqual([])
    // A refused install reopens the server to new terminals.
    await server.expectOpenToTerminals()
  })

  it('admits no new terminal from the count through the intent write, the reply and the stop', async () => {
    const intentWrite = Promise.withResolvers<void>()
    const server = await makeServer({
      writeIntent: async (...args) => {
        await intentWrite.promise
        return writePendingOrcadActivationIntent(...args)
      }
    })
    await server.download()

    const installing = server.updater.install('runtime', INSTALL_PIN)
    await vi.waitFor(() => expect(server.host.censusCount).toBe(1))
    await expect(server.admission.admit(undefined)).rejects.toThrow(
      TerminalUpdateAdmissionClosedError
    )
    // A desktop's own census closing and reopening its timed gate must not reopen the install's.
    server.admission.close(60_000, 'census')
    server.admission.close(0, 'census')
    await expect(server.admission.admit(undefined)).rejects.toThrow(
      TerminalUpdateAdmissionClosedError
    )
    expect(existsSync(server.intentPath)).toBe(false)

    intentWrite.resolve()
    await expect(installing).resolves.toEqual({
      accepted: true,
      fromVersion: '1.4.300',
      targetVersion: '1.4.301',
      runtimeId: 'runtime'
    })
    expect(JSON.parse(await readFile(server.intentPath, 'utf8'))).toMatchObject({
      schemaVersion: 1,
      candidateVersion: '0.1.0+aaaaaaaaaaaa',
      candidateAppVersion: '1.4.301',
      buildHash: '0123456789abcdef',
      fromVersion: '1.4.300',
      incumbentPid: process.pid
    })
    // The reply has left; the stop follows, and admission stays closed until the process is gone.
    await vi.waitFor(() => expect(server.host.stops).toEqual(['remote update']))
    await expect(server.admission.admit(undefined)).rejects.toThrow(
      TerminalUpdateAdmissionClosedError
    )
    expect(() => server.updater.check('runtime', CHECK_PIN)).toThrow(/already updating/)
  })

  it('refuses when a daemon generation the candidate cannot attach replaced the staged one, then installs once it is gone', async () => {
    const server = await makeServer()
    await server.download()
    // Staging saw no daemon; one from a build the candidate cannot attach has started since.
    server.host.generations = [{ protocolVersion: 99, entryPath: null }]
    server.host.census = { ...NO_TERMINALS, liveSessions: 1, daemonProtocolVersion: 99 }

    await expect(server.updater.install('runtime', INSTALL_PIN)).rejects.toThrow(
      /cannot attach live terminal daemon \(protocol 99\)/
    )
    expect(server.updater.getSnapshot('runtime').status).toMatchObject({
      state: 'error',
      failurePhase: 'install',
      version: '1.4.301'
    })
    expect(existsSync(server.intentPath)).toBe(false)
    await server.expectOpenToTerminals()

    // A daemon that answers but cannot be identified is no better.
    server.host.generations = null
    await expect(server.updater.install('runtime', INSTALL_PIN)).rejects.toThrow(/Cannot verify/)

    server.host.generations = [{ protocolVersion: 67, entryPath: null }]
    server.host.census = { ...NO_TERMINALS, liveSessions: 1, daemonProtocolVersion: 67 }
    await expect(server.updater.install('runtime', INSTALL_PIN)).resolves.toMatchObject({
      accepted: true
    })
  })
})

describe('a host stop during an install', () => {
  it('starts no daemon scan and no terminal count once it has stopped waiting for a starting terminal', async () => {
    const server = await makeServer()
    await server.download()
    const starting = await server.admission.admit(undefined)
    const refused = expect(server.updater.install('runtime', INSTALL_PIN)).rejects.toThrow(
      /stopping/
    )
    await vi.waitFor(() => expect(server.admission.isClosed()).toBe(true))

    // The terminal is still starting; the stop does not wait for it.
    await server.updater.close()
    await refused
    starting.release()
    await new Promise((resolve) => setImmediate(resolve))

    expect([server.host.generationScans, server.host.censusCount]).toEqual([0, 0])
    expect(existsSync(server.intentPath)).toBe(false)
  })

  it.each(['daemon scan', 'terminal count'] as const)(
    'starts no %s when the stop lands just before it',
    async (next) => {
      const stopped = Promise.withResolvers<void>()
      const server = await makeServer(
        next === 'terminal count'
          ? {
              listDaemonGenerations: async () => {
                void server.updater.close().then(stopped.resolve)
                return []
              }
            }
          : {}
      )
      if (next === 'daemon scan') {
        vi.spyOn(server.admission, 'waitForSpawnsToSettle').mockImplementationOnce(async () => {
          void server.updater.close().then(stopped.resolve)
          return true
        })
      }
      await server.download()

      await expect(server.updater.install('runtime', INSTALL_PIN)).rejects.toThrow(/stopping/)
      await stopped.promise

      expect([server.host.generationScans, server.host.censusCount]).toEqual([0, 0])
      expect(existsSync(server.intentPath)).toBe(false)
    }
  )

  it('is not stranded by a stop raised from inside the terminal count', async () => {
    const stopped = Promise.withResolvers<void>()
    const server = await makeServer({
      collectTerminalCensus: () => {
        void server.updater.close().then(stopped.resolve)
        return new Promise(() => {})
      }
    })
    await server.download()

    await expect(server.updater.install('runtime', INSTALL_PIN)).rejects.toThrow(/stopping/)
    await stopped.promise

    await server.expectOpenToTerminals()
  })

  it('does not wait for a terminal count the daemon never answers', async () => {
    let asked = 0
    const server = await makeServer({
      collectTerminalCensus: () => {
        asked += 1
        return new Promise(() => {})
      }
    })
    await server.download()
    const refused = expect(server.updater.install('runtime', INSTALL_PIN)).rejects.toThrow(
      /stopping/
    )
    await vi.waitFor(() => expect(asked).toBe(1))

    await server.updater.close()
    await refused

    expect(existsSync(server.intentPath)).toBe(false)
  })
})

describe('version pins', () => {
  it('installs only the version the caller named, and leaves everything as it was on a mismatch', async () => {
    const server = await makeServer()
    expect(server.updater.check('runtime', { targetTag: 'v1.4.302' })).toMatchObject({
      pinnedVersion: '1.4.302'
    })
    await vi.waitFor(() => expect(server.state()).toBe('available'))
    await server.updater.download('runtime')
    await vi.waitFor(() => expect(server.state()).toBe('downloaded'))

    await expect(server.updater.install('runtime', INSTALL_PIN)).rejects.toThrow(
      'remote_update_version_mismatch'
    )
    expect(server.state()).toBe('downloaded')
    expect(server.host.censusCount).toBe(0)
    expect(existsSync(server.intentPath)).toBe(false)
    await server.expectOpenToTerminals()

    await expect(
      server.updater.install('runtime', { expectedVersion: '1.4.302' })
    ).resolves.toMatchObject({ accepted: true, targetVersion: '1.4.302' })
  })

  it('refuses to check or install without a version from the desktop', async () => {
    const server = await makeServer()
    const guidance =
      'This server update must come from a desktop that holds the team update policy.'

    expect(() => server.updater.check('runtime')).toThrow(guidance)
    expect(() => server.updater.check('runtime', { targetTag: ' ' })).toThrow(guidance)
    expect(server.state()).toBe('idle')
    await server.download()

    await expect(server.updater.install('runtime')).rejects.toThrow(guidance)
    await expect(server.updater.install('runtime', { expectedVersion: ' ' })).rejects.toThrow(
      guidance
    )
    expect(server.state()).toBe('downloaded')
    expect(existsSync(server.intentPath)).toBe(false)
  })
})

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

  it('keeps the downloaded build when the same release is found again, and installs it', async () => {
    const server = await serverOffering(release('1.4.301', 'a'.repeat(64)))

    server.updater.check('runtime', CHECK_PIN)
    await vi.waitFor(() => expect(server.state()).not.toBe('checking'))

    expect(server.updater.getSnapshot('runtime').status).toEqual({
      state: 'downloaded',
      version: '1.4.301'
    })
    await expect(server.updater.install('runtime', INSTALL_PIN)).resolves.toMatchObject({
      accepted: true,
      targetVersion: '1.4.301'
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

    server.updater.check('runtime', CHECK_PIN)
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

    await server.updater.check('runtime', CHECK_PIN)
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
    server.updater.check('runtime', { targetTag: published.release.tag })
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
      server.updater.check('runtime', { targetTag: `v1.4.${300 + currentVersion}` })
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

    server.updater.check('runtime', CHECK_PIN)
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

    server.updater.check('runtime', { targetTag: server.published.release.tag })
    await vi.waitFor(() => expect(server.state()).not.toBe('checking'))

    expect(server.updater.getSnapshot('runtime').status).toMatchObject({
      state: 'available',
      version: server.published.release.version
    })
    await expect(server.updater.install('runtime', INSTALL_PIN)).rejects.toThrow(
      'remote_update_not_downloaded'
    )
  })
})

describe('operation ownership', () => {
  it('accepts one of two installs sent together and writes one intent', async () => {
    let writes = 0
    const server = await makeServer({
      writeIntent: async (...args) => {
        writes += 1
        return writePendingOrcadActivationIntent(...args)
      }
    })
    await server.download()

    const results = await Promise.allSettled([
      server.updater.install('runtime', INSTALL_PIN),
      server.updater.install('runtime', INSTALL_PIN)
    ])

    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected'])
    expect(writes).toBe(1)
  })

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
      await server.updater.check('runtime', CHECK_PIN)
      await vi.waitFor(() => expect(server.state()).toBe('available'))
      await server.updater.download('runtime')
      await vi.waitFor(() => expect(order).toEqual(['work running']))

      await server.updater.close()
      order.push('host stopped')

      expect(order).toEqual(['work running', 'work stopped', 'host stopped'])
      expect(() => server.updater.check('runtime', CHECK_PIN)).toThrow(/stopping/)
      expect(() => server.updater.download('runtime')).toThrow(/stopping/)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'host shutdown ends a blocked install probe and its child before it returns',
    async () => {
      // The probe runs `sh` from PATH; this one starts a child and never answers.
      const bin = await mkdtemp(join(tmpdir(), 'orcad-probe-bin-'))
      cleanups.push(() => rm(bin, { recursive: true, force: true }))
      const pids = join(bin, 'pids')
      // The pid file is named through the environment, so no path is spliced into the script.
      await writeFile(
        join(bin, 'sh'),
        '#!/bin/sh\nsleep 300 &\necho "$$ $!" > "$ORCAD_TEST_PROBE_PIDS"\nwait\n',
        { mode: 0o755 }
      )
      process.env.ORCAD_TEST_PROBE_PIDS = pids
      const path = process.env.PATH
      process.env.PATH = `${bin}:${path}`
      cleanups.push(async () => {
        process.env.PATH = path
        delete process.env.ORCAD_TEST_PROBE_PIDS
      })
      const server = await makeServer({ isSlotComplete: undefined })
      await server.download()

      const installing = server.updater.install('runtime', INSTALL_PIN)
      // Cancelled, which is not the same as the staged build being incomplete.
      const refused = expect(installing).rejects.toThrow(/stopping/)
      await vi.waitFor(() => expect(existsSync(pids)).toBe(true))
      const [shell, child] = (await readFile(pids, 'utf8')).trim().split(' ').map(Number)
      expect(() => process.kill(child, 0)).not.toThrow()

      await server.updater.close()
      await refused

      // An exited process nobody has reaped yet still answers a signal; it runs nothing.
      const gone = (pid: number): boolean => {
        try {
          process.kill(pid, 0)
        } catch {
          return true
        }
        return /^\s*Z/.test(
          execFileSync('ps', ['-o', 'stat=', '-p', String(pid)], { encoding: 'utf8' })
        )
      }
      await vi.waitFor(() => expect([gone(shell), gone(child)]).toEqual([true, true]))
      expect(existsSync(server.intentPath)).toBe(false)
      // The staged build is still there for the next start: a cancelled probe proves nothing missing.
      expect(server.updater.getSnapshot('runtime').status).toMatchObject({
        state: 'error',
        failurePhase: 'install',
        message: expect.stringMatching(/stopping/)
      })
    }
  )
})
