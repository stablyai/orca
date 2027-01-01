import {
  holdChatMoveInstall,
  releaseChatMoveInstall
} from '../../updater/lifecycle/chat-move-install-hold'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcadTerminalCensus } from '#shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import {
  foregroundReplacementServeArgs,
  orcadServeArgs
} from '#shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import {
  orcadPendingActivationPath,
  orcadUpdateNoticePath
} from '#shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { UPDATER_FAILURE_COPY } from '#shared/updater/updater-failure-copy'
import { parseArgs } from '../serve-startup/orcad-command-arguments'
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
  it('a working step holds the restart back until it ends, also after its move was released', async () => {
    const server = await makeServer()
    await server.download()
    const starting = await server.admission.admit(undefined)
    const installing = server.updater.install('runtime', INSTALL_PIN)
    const step = Promise.withResolvers<void>()
    const working = holdChatMoveInstall('one', () => step.promise)
    try {
      await holdChatMoveInstall('two', async () => {})
      releaseChatMoveInstall('two')
      releaseChatMoveInstall('one')
      starting.release()
      await expect(installing).rejects.toThrow('remote_update_busy')
      expect(existsSync(server.intentPath)).toBe(false)
      await server.expectOpenToTerminals()
    } finally {
      step.resolve()
      await working
    }
    await expect(server.updater.install('runtime', INSTALL_PIN)).resolves.toMatchObject({
      accepted: true
    })
  })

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

  it('offers the newest release to a client that names no version, as phones do', async () => {
    const server = await makeServer()
    server.updater.check('runtime', { includePrerelease: false, includePerfPrerelease: false })
    await vi.waitFor(() => expect(server.state()).not.toBe('checking'))

    expect(server.updater.getSnapshot('runtime').status).toMatchObject({
      state: 'available',
      version: '1.4.301'
    })
  })

  it.each(['not-published', 'asset-missing'] as const)(
    'reports releaseNotReady instead of not-available when a newer tag is %s',
    async (reason) => {
      const server = await makeServer({
        resolveRelease: async () => ({ available: false, reason })
      })

      server.updater.check('runtime', CHECK_PIN)
      await vi.waitFor(() => expect(server.state()).not.toBe('checking'))

      expect(server.updater.getSnapshot('runtime').status).toEqual({
        state: 'error',
        messageCode: 'releaseNotReady',
        message: UPDATER_FAILURE_COPY.releaseNotReady,
        retryable: true,
        userInitiated: true
      })
    }
  )

  it('still reports not-available when an unavailable tag is not newer than the running server', async () => {
    const server = await makeServer({
      resolveRelease: async () => ({ available: false, reason: 'not-published' })
    })

    server.updater.check('runtime', { targetTag: 'v1.4.300' })
    await vi.waitFor(() => expect(server.state()).not.toBe('checking'))

    expect(server.updater.getSnapshot('runtime').status).toEqual({
      state: 'not-available',
      userInitiated: true
    })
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
})

describe('foreground cutover replacement args', () => {
  it('parses replacement argv cleanly in orcad parseArgs when initial serve used --mobile-pairing or --grant-desktop-control', () => {
    const mobileInitial = {
      mobilePairing: true,
      bind: '100.64.0.1',
      port: '6769',
      force: true
    }
    const desktopControlInitial = {
      grantDesktopControl: true,
      allowPublic: true,
      force: true
    }

    expect(parseArgs(orcadServeArgs(mobileInitial))).toMatchObject({
      bind: '100.64.0.1',
      port: 6769,
      mobilePairing: true
    })
    expect(parseArgs(orcadServeArgs(desktopControlInitial))).toMatchObject({
      grantDesktopControl: true,
      allowPublic: true
    })

    expect(parseArgs(orcadServeArgs(foregroundReplacementServeArgs(mobileInitial)))).toMatchObject({
      bind: '100.64.0.1',
      port: 6769,
      noPairing: true
    })
    expect(
      parseArgs(orcadServeArgs(foregroundReplacementServeArgs(desktopControlInitial)))
    ).toMatchObject({
      noPairing: true,
      allowPublic: true
    })
  })
})

describe('a server that updates itself', () => {
  afterEach(() => vi.useRealTimers())

  /** Runs the server's own schedule on a fast clock; its file work stays real. */
  async function scheduled(overrides: Partial<OrcadRemoteUpdaterSetupOptions> = {}) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    const server = await makeServer(overrides)
    cleanups.push(() => server.updater.close())
    const work = { running: false, startsAtCommit: false }
    server.updater.startSchedule({
      checksEnabled: () => true,
      installsEnabled: () => true,
      delayDays: () => 0,
      hasWork: () => work.running || work.startsAtCommit,
      isQuiet: async () => !work.running
    })
    /** Fires the schedule's next look and waits until it has set the one after. */
    const look = async (times: number): Promise<void> => {
      for (let count = 0; count < times; count += 1) {
        await vi.advanceTimersToNextTimerAsync()
        do {
          await new Promise((resolve) => setImmediate(resolve))
        } while (vi.getTimerCount() === 0)
      }
    }
    return { ...server, work, look }
  }

  it('waits while an agent works, and is not caught out by one that starts as it commits', async () => {
    const server = await scheduled()
    server.work.running = true
    await server.look(5)
    expect(server.state()).toBe('downloaded')
    expect(server.host.stops).toEqual([])

    server.work.running = false
    server.work.startsAtCommit = true
    await server.look(2)
    expect(server.host.censusCount).toBe(1)
    expect(server.host.stops).toEqual([])
    expect(existsSync(server.intentPath)).toBe(false)
    expect(server.state()).toBe('downloaded')
    await server.expectOpenToTerminals()

    server.work.startsAtCommit = false
    await server.look(3)
    expect(server.host.stops).toEqual(['remote update'])
  })

  it('never restarts by itself onto a version that was rolled back here', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orcad-rolled-back-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    await mkdir(dirname(orcadUpdateNoticePath(root)), { recursive: true })
    await writeFile(
      orcadUpdateNoticePath(root),
      JSON.stringify({ targetVersion: '1.4.301', message: 'It did not start.' })
    )
    const server = await scheduled({ userDataPath: root })
    await server.look(4)
    expect(server.state()).toBe('available')
    // A client's check clears the notice, and its download leaves the build ready.
    await server.download()
    await server.look(4)
    expect(server.host.stops).toEqual([])

    const restarted = await scheduled({ userDataPath: root })
    await restarted.look(4)
    expect(restarted.state()).toBe('available')
    expect(restarted.host.stops).toEqual([])
  })

  it('runs the full supervised self-update flow on Linux arm64 with arm64 asset, host platform, and idle safety', async () => {
    const resolvedArches: string[] = []
    const stagedTargets: { arch: string; platform: string; assetName: string }[] = []
    const server = await scheduled({
      arch: 'arm64',
      resolveRelease: async ({ arch, targetTag }) => {
        resolvedArches.push(arch)
        return {
          available: true,
          release: {
            tag: targetTag ?? 'v1.4.301',
            version: (targetTag ?? 'v1.4.301').slice(1),
            assetName: `orca-server-linux-${arch}.tar.gz`,
            tarballUrl: `https://example.invalid/orca-server-linux-${arch}.tar.gz`,
            expectedSha256: 'b'.repeat(64)
          }
        }
      },
      stageRelease: async ({ arch, host, release }) => {
        stagedTargets.push({ arch, platform: host.relayPlatform, assetName: release.assetName })
        return { ...CANDIDATE, appVersion: release.version }
      }
    })

    expect(server.updater.getSnapshot('runtime').support).toEqual({
      installMode: 'supervised-headless-serve',
      automatic: true,
      reason: 'available',
      distribution: { kind: 'server', arch: 'arm64' }
    })

    server.work.running = true
    await server.look(4)
    expect(resolvedArches).toEqual(['arm64'])
    expect(stagedTargets).toEqual([
      { arch: 'arm64', platform: 'linux-arm64', assetName: 'orca-server-linux-arm64.tar.gz' }
    ])
    expect(server.state()).toBe('downloaded')
    expect(server.host.stops).toEqual([])

    server.work.running = false
    await server.look(3)
    expect(server.host.stops).toEqual(['remote update'])
    expect(JSON.parse(await readFile(server.intentPath, 'utf8'))).toMatchObject({
      candidateVersion: '0.1.0+aaaaaaaaaaaa',
      candidateAppVersion: '1.4.301',
      fromVersion: '1.4.300'
    })
  })
})
