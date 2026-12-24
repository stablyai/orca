import { execFileSync, spawn, type ChildProcess } from 'node:child_process'
import { createServer } from 'node:net'
import { createHash } from 'node:crypto'
import { getEventListeners, once } from 'node:events'
import { constants, existsSync } from 'node:fs'
import {
  mkdir,
  mkdtemp,
  open,
  readdir,
  readFile,
  realpath,
  rm,
  rmdir,
  symlink,
  utimes,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { OrcadTerminalCensus } from '../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { RELAY_INSTALL_LOCK_NAME } from '../../../shared/remote-runtime/relay/relay-install-lock-name'
import { ORCAD_TARBALL_CORE_ARTIFACTS } from '../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { daemonRuntimeDirFor } from '../../daemon/endpoint/publication/daemon-runtime-dir'
import {
  ensureDaemonSocketDirAsync,
  shortDaemonSocketDir
} from '../../daemon/endpoint/publication/daemon-socket-endpoint-path'
import { listLiveDaemonGenerations } from '../../daemon/launch/daemon-generation-liveness'
import {
  getDaemonPidPath,
  getDaemonSocketPath,
  getDaemonTokenPath,
  publishDaemonPidFile
} from '../../daemon/launch/daemon-spawner'
import {
  emptyOrcadActivationRecord,
  serializeOrcadActivationRecord
} from '../../managed-server/activation/orcad-activation-record'
import type { OrcadHostTransport } from '../../managed-server/install/orcad-host-transport'
import { createLocalOrcadHostTransport } from '../../managed-server/install/orcad-local-host-transport'
import { getRemoteHostPlatform } from '../../ssh/remote-host/ssh-remote-platform'
import type { ExtractedOrcadRelease } from './orcad-release-archive'
import { stageAndPreflightOrcadRelease } from './orcad-remote-updater-staging'
import { gcStandaloneOrcadSlots } from './orcad-standalone-slot-gc'
import { cliCacheStates, prepareCachedCli, withSplitCli } from './testing/orcad-cli-release'
import { untilAborted } from './orcad-terminal-restart-safety'

const host = getRemoteHostPlatform('linux-x64')
const version = (c: string): string => `0.1.0+${c.repeat(12)}`
const sha = (c: string): string => c.repeat(64)
const [A, B, C, D, E] = ['a', 'b', 'c', 'd', 'e'].map(version)

const cleanups: (() => Promise<void> | void)[] = []
afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()!()
  }
})

const DAEMON_SOURCE = `
const net = require('node:net')
const server = net.createServer((socket) => socket.on('error', () => {}))
server.listen(process.argv[process.argv.indexOf('--socket') + 1], () => process.stdout.write('ready'))
`

type Profile = Awaited<ReturnType<typeof makeProfile>>

async function prepareSocket(runtimeDir: string, protocol: number): Promise<string> {
  const socketPath = getDaemonSocketPath(runtimeDir, protocol)
  await ensureDaemonSocketDirAsync(socketPath)
  const uid = process.getuid?.()
  // The parent belongs to every daemon for this user. Only remove our empty profile directory.
  if (uid !== undefined && dirname(socketPath) === shortDaemonSocketDir(runtimeDir, uid)) {
    cleanups.push(() => rmdir(dirname(socketPath)).catch(() => {}))
  }
  return socketPath
}

async function makeProfile() {
  const userDataPath = await realpath(await mkdtemp(join(tmpdir(), 'orcad-stage-')))
  cleanups.push(() => rm(userDataPath, { recursive: true, force: true }))
  const remoteRoot = join(userDataPath, '.orca-remote')
  const runtimeDir = daemonRuntimeDirFor(userDataPath)
  await mkdir(join(remoteRoot, 'runtimes'), { recursive: true })
  await mkdir(runtimeDir, { recursive: true })
  const slotDir = (fullVersion: string): string => join(remoteRoot, `orcad-${fullVersion}`)
  const runtimePath = (digest: string): string => join(remoteRoot, 'runtimes', `node-${digest}`)
  return {
    userDataPath,
    remoteRoot,
    runtimeDir,
    slotDir,
    runtimePath,
    async slot(fullVersion: string, digest: string, complete = true): Promise<string> {
      const dir = slotDir(fullVersion)
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, '.version'), fullVersion)
      await writeFile(join(dir, '.runtime-node'), `${digest}\n`)
      await writeFile(join(dir, 'daemon-entry.js'), DAEMON_SOURCE)
      if (complete) {
        await writeFile(join(dir, '.install-complete'), '')
      }
      await mkdir(join(runtimePath(digest), 'bin'), { recursive: true })
      await writeFile(join(runtimePath(digest), 'bin', 'node'), '#!/bin/sh\n', { mode: 0o755 })
      await writeFile(join(runtimePath(digest), '.verified'), '')
      return dir
    },
    async record(active: string | null, previous: string | null): Promise<void> {
      await writeFile(
        join(remoteRoot, 'orcad-active.json'),
        serializeOrcadActivationRecord({ ...emptyOrcadActivationRecord(), active, previous })
      )
    },
    /** A real process serving a real socket, published the way a daemon publishes itself. */
    async daemon(
      protocol: number,
      entryPath: string | null,
      pid?: number,
      /** The spelling of the data root the daemon's server was started with. */
      startedUnder = userDataPath
    ): Promise<ChildProcess> {
      const spelled = daemonRuntimeDirFor(startedUnder)
      const socketPath = await prepareSocket(spelled, protocol)
      const child = spawn(
        process.execPath,
        [
          entryPath ?? join(slotDir(A), 'daemon-entry.js'),
          '--socket',
          socketPath,
          '--token',
          getDaemonTokenPath(spelled, protocol)
        ],
        { stdio: ['ignore', 'pipe', 'inherit'] }
      )
      cleanups.push(async () => {
        child.kill('SIGKILL')
        await rm(socketPath, { force: true })
      })
      await once(child.stdout!, 'data')
      publishDaemonPidFile(getDaemonPidPath(runtimeDir, protocol), {
        pid: pid ?? child.pid!,
        startedAtMs: null,
        ...(entryPath ? { entryPath } : {})
      })
      return child
    },
    gc(extra: Partial<Parameters<typeof gcStandaloneOrcadSlots>[0]> = {}) {
      return gcStandaloneOrcadSlots({ userDataPath, host, installRoot: slotDir(C), ...extra })
    }
  }
}

type Exec = NonNullable<OrcadHostTransport['execWithClosedStdin']>

/** Watches, or rewrites, each host command: `work` ones can be cancelled, `cleanup` ones cannot. */
function observedTransport(
  inner: OrcadHostTransport,
  hooks: {
    work?: (command: string) => void
    cleanup?: (command: string) => void
    rewrite?: (command: string) => string
  },
  channel: 'work' | 'cleanup' = 'work'
): OrcadHostTransport {
  const run =
    (exec: Exec): Exec =>
    (command, options) => {
      hooks[channel]?.(command)
      return exec(channel === 'work' ? (hooks.rewrite?.(command) ?? command) : command, options)
    }
  return {
    ...inner,
    exec: run(inner.exec),
    execWithClosedStdin: run(inner.execWithClosedStdin!),
    operationSignal: inner.operationSignal,
    withOperationSignal: (signal) =>
      observedTransport(inner.withOperationSignal!(signal), hooks, channel),
    get cleanupTransport() {
      return channel === 'work'
        ? observedTransport(inner.cleanupTransport!, hooks, 'cleanup')
        : undefined
    }
  }
}

/** A is three updates old: B then C replaced it, and D is staged. */
async function profileAfterTwoUpdates(): Promise<Profile> {
  const profile = await makeProfile()
  await profile.slot(A, sha('a'))
  await profile.slot(B, sha('b'))
  await profile.slot(C, sha('c'))
  await profile.slot(D, sha('d'))
  await profile.slot(E, sha('e'))
  await profile.record(C, B)
  return profile
}

describe.skipIf(process.platform === 'win32')('standalone slot collection', () => {
  it('keeps the slot and runtime of a daemon still running a build two updates old', async () => {
    const profile = await profileAfterTwoUpdates()
    await profile.daemon(9001, join(profile.slotDir(A), 'daemon-entry.js'))

    await expect(profile.gc({ keepSlotDirs: [profile.slotDir(D)] })).resolves.toEqual({
      state: 'collected'
    })

    for (const kept of [A, B, C, D]) {
      expect(existsSync(join(profile.slotDir(kept), 'daemon-entry.js')), kept).toBe(true)
    }
    expect(existsSync(join(profile.runtimePath(sha('a')), 'bin', 'node'))).toBe(true)
    // The dead slot proves the pass really collected.
    expect(existsSync(profile.slotDir(E))).toBe(false)
  })

  it('pins a daemon reached through a symlinked data root', async () => {
    const profile = await profileAfterTwoUpdates()
    const alias = join(await realpath(await mkdtemp(join(tmpdir(), 'orcad-alias-'))), 'data')
    cleanups.push(() => rm(dirname(alias), { recursive: true, force: true }))
    await symlink(profile.userDataPath, alias)
    await profile.daemon(9001, join(alias, '.orca-remote', `orcad-${A}`, 'daemon-entry.js'))

    await profile.gc()

    expect(existsSync(profile.slotDir(A))).toBe(true)
    expect(existsSync(profile.slotDir(E))).toBe(false)
  })

  it('still pins a daemon whose entry file is gone when it was recorded through a symlinked data root', async () => {
    const profile = await profileAfterTwoUpdates()
    const alias = join(await realpath(await mkdtemp(join(tmpdir(), 'orcad-alias-'))), 'data')
    cleanups.push(() => rm(dirname(alias), { recursive: true, force: true }))
    await symlink(profile.userDataPath, alias)
    await profile.daemon(9001, join(alias, '.orca-remote', `orcad-${A}`, 'daemon-entry.js'))
    await rm(join(profile.slotDir(A), 'daemon-entry.js'))

    await profile.gc()

    expect(existsSync(profile.slotDir(A))).toBe(true)
    expect(existsSync(profile.slotDir(E))).toBe(false)
  })

  it('removes nothing while a daemon started under another spelling of a long data root is alive', async () => {
    const profile = await profileAfterTwoUpdates()
    // Long enough that the daemon's socket is relocated to a directory named after this spelling.
    const alias = join(
      await realpath(await mkdtemp(join(tmpdir(), 'orcad-alias-'))),
      'a-data-root-spelled-long-enough-to-relocate-its-terminal-daemon-socket-somewhere-shorter'
    )
    cleanups.push(() => rm(dirname(alias), { recursive: true, force: true }))
    await symlink(profile.userDataPath, alias)
    const entry = join(profile.slotDir(A), 'daemon-entry.js')
    const daemon = await profile.daemon(9001, entry, undefined, alias)
    expect(getDaemonSocketPath(daemonRuntimeDirFor(alias), 9001)).not.toContain(alias)

    const result = await profile.gc()

    expect(result.state).toBe('blocked')
    expect(daemon.exitCode).toBeNull()
    for (const kept of [A, B, C, D, E]) {
      expect(existsSync(profile.slotDir(kept)), kept).toBe(true)
    }
  })

  it('pins every live generation and ignores a record whose pid now belongs to another process', async () => {
    const profile = await profileAfterTwoUpdates()
    const stale = version('f')
    await profile.slot(stale, sha('f'))
    await profile.daemon(9001, join(profile.slotDir(A), 'daemon-entry.js'))
    await profile.daemon(9002, join(profile.slotDir(D), 'daemon-entry.js'))
    // Generation 9003's daemon is gone and its pid was reused by this test process.
    publishDaemonPidFile(getDaemonPidPath(profile.runtimeDir, 9003), {
      pid: process.pid,
      startedAtMs: null,
      entryPath: join(profile.slotDir(stale), 'daemon-entry.js')
    })

    await expect(profile.gc()).resolves.toEqual({ state: 'collected' })

    expect(existsSync(profile.slotDir(A))).toBe(true)
    expect(existsSync(profile.slotDir(D))).toBe(true)
    expect(existsSync(profile.slotDir(stale))).toBe(false)
    expect(existsSync(profile.slotDir(E))).toBe(false)
  })

  // Signalling pid 1 is refused for anyone but root, which is what an unreadable process looks like.
  it.skipIf(process.getuid?.() === 0)(
    'removes nothing while a recorded pid is alive but cannot be inspected',
    async () => {
      const profile = await profileAfterTwoUpdates()
      publishDaemonPidFile(getDaemonPidPath(profile.runtimeDir, 9001), {
        pid: 1,
        startedAtMs: null,
        entryPath: join(profile.slotDir(A), 'daemon-entry.js')
      })

      const result = await profile.gc()

      expect(result.state).toBe('blocked')
      for (const kept of [A, B, C, D, E]) {
        expect(existsSync(profile.slotDir(kept)), kept).toBe(true)
      }
    }
  )

  it.each([
    ['its record is torn', 'torn'],
    ['its record names another process', 'foreign'],
    ['its record names no bundle', 'no-entry']
  ] as const)('removes nothing while a daemon answers but %s', async (_name, fault) => {
    const profile = await profileAfterTwoUpdates()
    const entry = join(profile.slotDir(A), 'daemon-entry.js')
    await profile.daemon(
      9001,
      fault === 'no-entry' ? null : entry,
      fault === 'foreign' ? 1 : undefined
    )
    if (fault === 'torn') {
      await writeFile(getDaemonPidPath(profile.runtimeDir, 9001), '{"pid":')
    }

    const result = await profile.gc()

    expect(result.state).toBe('blocked')
    for (const kept of [A, B, C, D, E]) {
      expect(existsSync(profile.slotDir(kept)), kept).toBe(true)
    }
  })

  it('starts no generation probe for a caller that is already cancelled', async () => {
    const profile = await makeProfile()
    // A stale record: without the cancel it is probed and read as exited.
    publishDaemonPidFile(getDaemonPidPath(profile.runtimeDir, 9001), {
      pid: process.pid,
      startedAtMs: null
    })

    await expect(
      listLiveDaemonGenerations(profile.runtimeDir, AbortSignal.abort(new Error('stopping')))
    ).rejects.toThrow(/stopping/)
  })

  it.skipIf(process.platform === 'win32')(
    'starts no fallback endpoint probe for a torn daemon record once it is cancelled',
    async () => {
      const profile = await makeProfile()
      // A record that is handed over only when written to, and then turns out torn.
      const pidPath = getDaemonPidPath(profile.runtimeDir, 9001)
      await mkdir(dirname(pidPath), { recursive: true })
      execFileSync('mkfifo', [pidPath])
      const stop = new AbortController()
      const scan = listLiveDaemonGenerations(profile.runtimeDir, stop.signal)
      scan.catch(() => {})

      const record = await open(pidPath, 'w')
      stop.abort(new Error('stopping'))
      await record.write('{"pid":')
      await record.close()

      // Without the cancel, the absent endpoint is probed and the scan answers that nothing is live.
      await expect(scan).rejects.toThrow(/stopping/)
    }
  )

  it.skipIf(process.platform === 'win32')(
    'starts no PID inspection when cancelled during an outer endpoint probe',
    async () => {
      const profile = await makeProfile()
      const socketPath = await prepareSocket(profile.runtimeDir, 9001)
      publishDaemonPidFile(getDaemonPidPath(profile.runtimeDir, 9001), {
        pid: process.pid,
        startedAtMs: null
      })
      const stop = new AbortController()
      const server = createServer((socket) => {
        stop.abort(new Error('stopping'))
        socket.end()
      })
      await new Promise<void>((resolve) => server.listen(socketPath, resolve))
      cleanups.push(() => new Promise<void>((resolve) => server.close(() => resolve())))

      // Without the abort checkpoint after the outer probe, PID inspection runs and returns null.
      await expect(listLiveDaemonGenerations(profile.runtimeDir, stop.signal)).rejects.toThrow(
        /stopping/
      )
    }
  )

  it('resolves no further bundle paths once cancelled during slot collection', async () => {
    const profile = await makeProfile()
    const stop = new AbortController()
    let secondGenerationRead = false
    const generations = [
      {
        protocolVersion: 66,
        get entryPath() {
          stop.abort(new Error('stopping'))
          return join(profile.slotDir(C), 'orcad.js')
        }
      },
      {
        protocolVersion: 67,
        get entryPath() {
          secondGenerationRead = true
          return null
        }
      }
    ]

    await expect(
      profile.gc({
        signal: stop.signal,
        keepSlotDirs: [profile.slotDir(D)],
        listDaemonGenerations: async () => generations
      })
    ).rejects.toThrow(/stopping/)
    expect(secondGenerationRead).toBe(false)
  })

  it('reads no further slot marker once it is cancelled', async () => {
    const profile = await profileAfterTwoUpdates()
    // Markers that answer only when written to: the pass reads C's first, then B's.
    const [markerC, markerB] = [C, B].map((slot) => join(profile.slotDir(slot), '.runtime-node'))
    for (const marker of [markerC, markerB]) {
      await rm(marker)
      execFileSync('mkfifo', [marker])
    }
    cleanups.push(async () => {
      // Releases a read still waiting on B's marker; with no reader there is nothing to release.
      const waiting = await open(markerB, constants.O_WRONLY | constants.O_NONBLOCK).catch(
        () => null
      )
      await waiting?.close()
    })
    const stop = new AbortController()
    const pass = profile.gc({ signal: stop.signal })
    pass.catch(() => {})

    const answerC = await open(markerC, 'w')
    stop.abort(new Error('stopping'))
    await answerC.close()

    await expect(pass).rejects.toThrow(/stopping/)
  })

  it('collects a partial slot no installer holds and leaves a locked one', async () => {
    const profile = await makeProfile()
    await profile.slot(C, sha('c'))
    await profile.record(C, null)
    const abandoned = await profile.slot(D, sha('d'), false)
    const installing = await profile.slot(E, sha('e'), false)
    await mkdir(join(installing, RELAY_INSTALL_LOCK_NAME))
    // A crashed installer's stale lock still marks a slot that install recovery owns.
    const crashed = await profile.slot(version('f'), sha('f'), false)
    await mkdir(join(crashed, RELAY_INSTALL_LOCK_NAME))
    const longAgo = new Date('2000-01-01T00:00:00Z')
    await utimes(join(crashed, RELAY_INSTALL_LOCK_NAME), longAgo, longAgo)

    await profile.gc()

    expect(existsSync(abandoned)).toBe(false)
    expect(existsSync(installing)).toBe(true)
    expect(existsSync(crashed)).toBe(true)
    expect(existsSync(profile.slotDir(C))).toBe(true)
  })

  it('keeps the slot of an accepted install request', async () => {
    const profile = await profileAfterTwoUpdates()
    await writeFile(
      join(profile.remoteRoot, 'orcad-pending-activation.json'),
      JSON.stringify({
        schemaVersion: 1,
        candidateVersion: D,
        candidateAppVersion: '1.4.301',
        buildHash: '0'.repeat(16),
        fromVersion: '1.4.300',
        requestedAt: new Date(0).toISOString(),
        incumbentPid: process.pid
      })
    )

    await profile.gc()

    expect(existsSync(profile.slotDir(D))).toBe(true)
    expect(existsSync(profile.slotDir(E))).toBe(false)
  })

  it('releases its slot claim when cancelled after taking it, so the next pass collects', async () => {
    const profile = await profileAfterTwoUpdates()
    const controller = new AbortController()
    let claimed = false
    // Cancel at the first work command after the claim's owner token is written.
    const conn = observedTransport(createLocalOrcadHostTransport({ signal: controller.signal }), {
      work: () => claimed && controller.abort(),
      cleanup: (command) => {
        claimed ||= command.includes('.gc-owner') && command.includes('printf')
      }
    })

    // A and D are kept so E is the only slot a claim can be taken for.
    const keepSlotDirs = [profile.slotDir(A), profile.slotDir(D)]
    await expect(
      profile.gc({ conn, signal: controller.signal, keepSlotDirs })
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(claimed).toBe(true)
    expect(existsSync(profile.slotDir(E))).toBe(true)
    expect(existsSync(`${profile.slotDir(E)}.gc-claim`)).toBe(false)
    await profile.gc()
    expect(existsSync(profile.slotDir(E))).toBe(false)
  })

  it('stops at every step when cancelled through a signal the supplied transport was not built with', async () => {
    // One uncancelled pass names every work command a collection of E runs, in order.
    const steps: string[] = []
    const dry = await profileAfterTwoUpdates()
    await dry.gc({
      conn: observedTransport(createLocalOrcadHostTransport(), { work: (c) => void steps.push(c) }),
      keepSlotDirs: [dry.slotDir(A), dry.slotDir(D)]
    })
    const rename = steps.findIndex((command) => command.includes('.gc-tombstone.'))
    expect(rename).toBeGreaterThan(0)

    // Cancel just before the listing, each probe, the rename and each later command.
    for (let cancelAt = 0; cancelAt < steps.length; cancelAt++) {
      const profile = await profileAfterTwoUpdates()
      const controller = new AbortController()
      let seen = 0
      let releasedClaim = false
      const conn = observedTransport(createLocalOrcadHostTransport(), {
        work: () => seen++ === cancelAt && controller.abort(),
        cleanup: (command) => {
          releasedClaim ||= command.includes('.gc-claim') && command.includes('RELEASED')
        }
      })

      await expect(
        profile.gc({
          conn,
          signal: controller.signal,
          keepSlotDirs: [profile.slotDir(A), profile.slotDir(D)]
        }),
        `cancel before step ${cancelAt}`
      ).rejects.toMatchObject({ name: 'AbortError' })

      // No command starts after the cancel, so a cancel up to the rename leaves E whole.
      expect(seen, `cancel before step ${cancelAt}`).toBe(cancelAt + 1)
      expect(existsSync(join(profile.slotDir(E), 'daemon-entry.js'))).toBe(cancelAt <= rename)
      expect(existsSync(`${profile.slotDir(E)}.gc-claim`)).toBe(false)
      expect(existsSync(join(profile.remoteRoot, 'runtimes', '.store-lock'))).toBe(false)
      if (cancelAt === rename) {
        // The claim was taken before the rename and is still given back.
        expect(releasedClaim).toBe(true)
      }
      // A cancel after the rename can leave E's renamed tree; the next pass removes it.
      await profile.gc({ keepSlotDirs: [profile.slotDir(A), profile.slotDir(D)] })
      expect((await readdir(profile.remoteRoot)).filter((name) => name.includes(E))).toEqual([])
    }
  })

  it('renames nothing after a cancel that lands past the last liveness probe, even on a transport it cannot bind', async () => {
    const profile = await profileAfterTwoUpdates()
    const controller = new AbortController()
    let ownershipChecks = 0
    const conn = {
      ...observedTransport(createLocalOrcadHostTransport(), {
        // The claim's ownership check is the last step between the final probe and the rename.
        cleanup: (command) => {
          if (command.includes('OWNED')) {
            ownershipChecks += 1
            controller.abort()
          }
        }
      }),
      withOperationSignal: undefined
    }

    await expect(
      profile.gc({
        conn,
        signal: controller.signal,
        keepSlotDirs: [profile.slotDir(A), profile.slotDir(D)]
      })
    ).rejects.toMatchObject({ name: 'AbortError' })

    expect(ownershipChecks).toBe(1)
    expect(existsSync(join(profile.slotDir(E), 'daemon-entry.js'))).toBe(true)
    expect(existsSync(`${profile.slotDir(E)}.gc-claim`)).toBe(false)
  })

  it('kills a running host command when cancelled through a separate signal', async () => {
    const profile = await profileAfterTwoUpdates()
    const controller = new AbortController()
    const pidFile = join(profile.userDataPath, 'listing-pid')
    const listingSent = Promise.withResolvers<void>()
    const isSlotListing = (command: string): boolean =>
      command.includes(`found=$(find "$base" -mindepth 1 -maxdepth 1 -type d -name 'orcad-*'`)
    // The slot listing hangs the way a stuck filesystem would; only the transport can cancel it.
    const conn = observedTransport(createLocalOrcadHostTransport(), {
      work: (command) => isSlotListing(command) && listingSent.resolve(),
      rewrite: (command) =>
        isSlotListing(command) ? `echo $$ > '${pidFile}'; sleep 600; ${command}` : command
    })

    const outcome = profile.gc({ conn, signal: controller.signal }).then(
      () => 'finished',
      (error: Error) => error.name
    )
    // gc runs other host commands first, so poll for the pid only once the listing is sent.
    const pid = await Promise.race([
      listingSent.promise,
      outcome.then((result) => {
        throw new Error(`gc ${result} before its slot listing`)
      })
    ])
      .then(() =>
        vi.waitFor(async () => {
          const value = Number((await readFile(pidFile, 'utf8')).trim())
          expect(value).toBeGreaterThan(0)
          return value
        })
      )
      // A failed wait must not leave the hung listing behind.
      .finally(() => controller.abort())

    await expect(outcome).resolves.toBe('AbortError')
    expect(() => process.kill(pid, 0)).toThrow()
    expect(existsSync(profile.slotDir(E))).toBe(true)
  })
})

const NODE_VERSION = '24.99.1'

/** A release as the verified archive step hands it over, with a stand-in runtime that answers the preflight. */
async function extractedRelease(
  profile: Profile,
  fullVersion: string,
  preflightBody: string
): Promise<ExtractedOrcadRelease> {
  const stagingDir = await mkdtemp(join(profile.remoteRoot, '.staging-'))
  const orcadDir = join(stagingDir, 'orca-server', 'orcad')
  const node = join(stagingDir, 'node')
  const script = `#!/bin/sh\n# ${fullVersion}\nif [ "$2" != --orcad-profile-state-preflight ]; then echo v${NODE_VERSION}; exit 0; fi\n${preflightBody}\n`
  await writeFile(node, script, { mode: 0o755 })
  const nodeSha256 = createHash('sha256').update(script).digest('hex')
  for (const artifact of ORCAD_TARBALL_CORE_ARTIFACTS) {
    await mkdir(dirname(join(orcadDir, artifact)), { recursive: true })
    await writeFile(join(orcadDir, artifact), artifact === 'daemon-entry.js' ? DAEMON_SOURCE : '')
  }
  await writeFile(join(orcadDir, 'out', 'package.json'), '{}')
  await writeFile(join(orcadDir, '.version'), fullVersion)
  await writeFile(join(orcadDir, '.runtime-node'), `${nodeSha256}\n`)
  return {
    runtime: 'node',
    stagingDir,
    topDir: join(stagingDir, 'orca-server'),
    orcadDir,
    appVersion: '1.4.301',
    fullVersion,
    nodeVersion: NODE_VERSION,
    nodeSha256,
    bundledNodeExecutablePath: node
  }
}

/** What a candidate prints; `commit` is the declaration a build makes only if it waits for its cutover's commit. */
const answer = (
  fullVersion: string,
  commit = '"candidateCommit":{"supervisorIpc":"1","heldIngress":true},'
): string =>
  `printf '{"type":"orca_profile_state_ready","nonce":"%s","runtime":"node","runtimeVersion":"${NODE_VERSION}","artifactVersion":"${fullVersion}","sqliteVersion":"3.0.0","revision":1,${commit}"liveDaemonProtocols":[9001],"daemonProtocol":{"protocolVersion":9001,"previousProtocolVersions":[]}}\\n' "$3"`

function stage(
  profile: Profile,
  release: ExtractedOrcadRelease,
  signal?: AbortSignal,
  readBuildHash?: () => Promise<string>,
  collectTerminalCensus: () => Promise<OrcadTerminalCensus> = async () => ({
    liveSessions: 1,
    startedSinceActivation: null,
    daemonProtocolVersion: 9001,
    daemonProtocolVersions: [9001],
    inProcessSessions: 0
  })
) {
  return stageAndPreflightOrcadRelease({
    userDataPath: profile.userDataPath,
    installRoot: profile.slotDir(C),
    arch: 'x64',
    host,
    release: {
      tag: `v${release.appVersion}`,
      version: release.appVersion,
      assetName: 'orca-server-linux-x64.tar.gz',
      tarballUrl: 'https://example.invalid/orca-server-linux-x64.tar.gz',
      expectedSha256: sha('0')
    },
    signal,
    downloadRelease: async () => release,
    ...(readBuildHash ? { readBuildHash } : {}),
    collectTerminalCensus,
    onPercent: () => {}
  })
}

// Local installs take the staging gate with flock, which only Linux ships.
describe.skipIf(process.platform !== 'linux')('staging a release on a real profile', () => {
  it.each(cliCacheStates)('restages a %s CLI', async (state) => {
    const profile = await makeProfile()
    const restage = async () => {
      const build = await extractedRelease(profile, D, answer(D))
      return stage(profile, state.startsWith('legacy') ? build : await withSplitCli(build))
    }
    const { remoteDir } = await restage()
    const { main, sentinel, pkg, original } = await prepareCachedCli(remoteDir, state)
    await restage()
    expect(existsSync(sentinel)).toBe(state === 'intact' || state === 'legacy')
    expect(await readFile(pkg, 'utf8')).toBe(original)
    if (!state.startsWith('legacy')) {
      expect(await readFile(main, 'utf8')).toBe('module.exports = 1')
    }
  })

  it('stages D beside a live daemon from A, and a refused D leaves A, B and C untouched', async () => {
    const profile = await makeProfile()
    for (const [fullVersion, digest] of [
      [A, 'a'],
      [B, 'b'],
      [C, 'c'],
      [E, 'e']
    ]) {
      await profile.slot(fullVersion, sha(digest))
    }
    await profile.record(C, B)
    const daemon = await profile.daemon(9001, join(profile.slotDir(A), 'daemon-entry.js'))

    const refused = await extractedRelease(profile, D, 'echo not-an-answer')
    await expect(stage(profile, refused)).rejects.toThrow()
    expect(existsSync(profile.slotDir(D))).toBe(false)
    expect(existsSync(profile.slotDir(E))).toBe(false)
    expect(existsSync(refused.stagingDir)).toBe(false)

    const good = await extractedRelease(profile, D, answer(D))
    const staged = await stage(profile, good)
    expect(staged).toMatchObject({
      fullVersion: D,
      remoteDir: profile.slotDir(D),
      daemonProtocol: { protocolVersion: 9001 },
      liveDaemonProtocols: [9001]
    })
    expect(await readFile(join(staged.remoteDir, '.install-complete'), 'utf8')).toBeDefined()
    await profile.gc({ keepSlotDirs: [staged.remoteDir] })

    for (const kept of [A, B, C, D]) {
      expect(existsSync(join(profile.slotDir(kept), 'daemon-entry.js')), kept).toBe(true)
    }
    expect(existsSync(join(profile.runtimePath(sha('a')), 'bin', 'node'))).toBe(true)
    expect(daemon.exitCode).toBeNull()
  })

  it('does not hand back a candidate when cancelled during its last step', async () => {
    const profile = await makeProfile()
    await profile.slot(C, sha('c'))
    await profile.record(C, null)
    const controller = new AbortController()
    const release = await extractedRelease(profile, D, answer(D))

    await expect(
      stage(profile, release, controller.signal, async () => {
        controller.abort()
        return '0'.repeat(16)
      })
    ).rejects.toMatchObject({ name: 'AbortError' })
  })

  it.each([
    ['predates the commit protocol', ''],
    [
      'speaks another supervisor protocol',
      '"candidateCommit":{"supervisorIpc":"0","heldIngress":true},'
    ],
    ['does not hold agent work', '"candidateCommit":{"supervisorIpc":"1","heldIngress":false},']
  ])(
    'refuses a healthy release that %s, before anything can ask for a restart',
    async (_name, commit) => {
      const profile = await makeProfile()
      await profile.slot(C, sha('c'))
      await profile.record(C, null)

      await expect(
        stage(profile, await extractedRelease(profile, D, answer(D, commit)))
      ).rejects.toThrow(/does not support supervised updates/)

      expect(existsSync(profile.slotDir(D))).toBe(false)
      expect(existsSync(join(profile.remoteRoot, 'orcad-pending-activation.json'))).toBe(false)
      expect(existsSync(profile.slotDir(C))).toBe(true)
    }
  )

  it('refuses a standalone Bun archive with the manual-update error without staging a slot', async () => {
    const profile = await makeProfile()
    await profile.slot(C, sha('c'))
    await profile.record(C, null)
    const stagingDir = join(profile.userDataPath, 'bun-staging')
    const orcadDir = join(stagingDir, 'orcad')
    await mkdir(orcadDir, { recursive: true })
    const installBundle = vi.fn()
    const preflight = vi.fn()

    await expect(
      stageAndPreflightOrcadRelease({
        userDataPath: profile.userDataPath,
        installRoot: profile.slotDir(C),
        arch: 'x64',
        host,
        release: {
          tag: 'v1.4.301',
          version: '1.4.301',
          assetName: 'orca-server-linux-x64.tar.gz',
          tarballUrl: 'https://example.invalid/orca-server-linux-x64.tar.gz',
          expectedSha256: 'a'.repeat(64)
        },
        downloadRelease: async () => ({
          runtime: 'standalone-bun',
          stagingDir,
          topDir: stagingDir,
          orcadDir,
          appVersion: '1.4.301',
          fullVersion: D
        }),
        installBundle,
        preflight,
        onPercent: () => {}
      })
    ).rejects.toThrow(/Update this server manually/)

    expect(installBundle).not.toHaveBeenCalled()
    expect(preflight).not.toHaveBeenCalled()
    expect(existsSync(profile.slotDir(D))).toBe(false)
    expect(existsSync(stagingDir)).toBe(false)
    expect(existsSync(profile.slotDir(C))).toBe(true)
  })

  it('stops waiting on a terminal count the daemon never answers when cancelled', async () => {
    const profile = await profileAfterTwoUpdates()
    const stop = new AbortController()
    let asked = 0
    const staging = stage(
      profile,
      await extractedRelease(profile, D, answer(D)),
      stop.signal,
      undefined,
      () => {
        asked += 1
        return new Promise(() => {})
      }
    )
    const refused = expect(staging).rejects.toThrow(/stopping/)
    await vi.waitFor(() => expect(asked).toBe(1), { timeout: 20_000 })

    stop.abort(new Error('This server is stopping.'))

    await refused
  })

  it('stops a blocked preflight on cancel, leaves no lock behind, and stages on retry', async () => {
    const profile = await makeProfile()
    await profile.slot(C, sha('c'))
    await profile.record(C, null)
    const started = join(profile.userDataPath, 'preflight-pid')
    const hang = join(profile.userDataPath, 'hang')
    await writeFile(hang, '')
    const body = `if [ -e '${hang}' ]; then echo $$ > '${started}'; sleep 600; fi\n${answer(D)}`
    const controller = new AbortController()
    const first = stage(profile, await extractedRelease(profile, D, body), controller.signal)
    const outcome = first.then(
      () => 'staged',
      (error: Error) => error.name
    )
    const preflightPid = await vi
      .waitFor(
        async () => {
          const pid = Number((await readFile(started, 'utf8')).trim())
          expect(pid).toBeGreaterThan(0)
          return pid
        },
        { timeout: 30_000 }
      )
      // A failed wait must not leave the sleeping preflight behind.
      .finally(() => controller.abort())

    await expect(outcome).resolves.toBe('AbortError')
    expect(() => process.kill(preflightPid, 0)).toThrow()
    expect(existsSync(join(profile.remoteRoot, 'runtimes', '.store-lock'))).toBe(false)
    expect(existsSync(join(profile.slotDir(D), RELAY_INSTALL_LOCK_NAME))).toBe(false)

    await rm(hang)
    const staged = await stage(profile, await extractedRelease(profile, D, body))
    expect(staged.remoteDir).toBe(profile.slotDir(D))
  })
})

describe('untilAborted', () => {
  it('leaves no stop listener behind when a check fails as it starts', async () => {
    const stop = new AbortController()
    const failing = (): Promise<never> => {
      throw new Error('census failed')
    }

    await expect(untilAborted(failing, stop.signal)).rejects.toThrow('census failed')

    expect(getEventListeners(stop.signal, 'abort')).toEqual([])
  })
})
