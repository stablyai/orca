import { spawn, type ChildProcess } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { ORCAD_RUNTIME_FALLBACK_FILENAME } from '#shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { ORCAD_STANDALONE_POSIX_EXECUTABLE } from '#shared/remote-runtime/orcad-distribution/orcad-standalone-executable'
import {
  foregroundReplacementServeArgs,
  orcadServeArgs
} from '#shared/remote-runtime/serve-supervisor/orcad-serve-argv'
import { getServeOptionValidationError } from '#shared/remote-runtime/serve-supervisor/serve-option-validation'
import { ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS } from '#shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { superviseServeService } from '../supervision/serve-supervised-service'
import { loadSupervisedOrcadUpdate } from '../startup/serve-orcad-launch'
import { runForegroundOrcadServe } from '../../launch'
import { currentServeChild, resetSupervisedServeStop } from '../supervision/serve-supervised-stop'
import { serveSupervisorBrakePath } from '../supervision/serve-supervisor-brake'
import { executeSupervisedOrcadCutover } from './serve-orcad-activation'
import { createSupervisedOrcadUpdate } from './serve-orcad-update-controller'
import { selectSupervisedOrcadBoot } from './serve-orcad-slot-selection'
import { superviseForegroundServe } from './serve-update-supervisor'
import {
  ACTIVE,
  alive,
  BUILD_HASH,
  CANDIDATE,
  children,
  createCandidateProfile,
  createProfile,
  FAKE_LAUNCHER,
  FAKE_SERVER,
  HOST,
  PROFILE_MEMBER
} from './testing/supervised-orcad-profile-fixture'

/**
 * One ordinary server generation. It does what the test orders it to: ask for the update and leave,
 * or crash.
 */
const GENERATION = `
const fs = require('node:fs');
process.on('SIGTERM', () => process.exit(0)); process.on('disconnect', () => process.exit(0));
process.on('message', (what) => {
  if (what === 'crash') process.exit(7);
  if (what === 'update') { fs.writeFileSync(process.env.FAKE_INTENT, JSON.stringify({ schemaVersion: 1,
    candidateVersion: '${CANDIDATE}', candidateAppVersion: '1.4.301', buildHash: '${BUILD_HASH}', fromVersion: '1.4.300',
    requestedAt: '2026-12-01T00:00:00.000Z', incumbentPid: process.pid })); process.exit(0); }
});
process.send('generation-ready');
`

const WRITTEN_AFTER_UPDATE = '{"state":"written-after-update"}\n'

afterEach(() => resetSupervisedServeStop())

/** The real service loop and the real cutover over a real profile; only the server processes are stand-ins. */
async function superviseProfile(
  candidate: 'healthy' | 'unhealthy' | 'changes-state',
  selectBoot?: typeof selectSupervisedOrcadBoot,
  /** Runs as a cutover returns, before the service loop sees the result. */
  onSettled?: (kind: string) => void,
  /** ACTIVE is an update that replaced the candidate's build just now. */
  updatedFromCandidate = false
) {
  const profile = { ...(await createCandidateProfile()), launcherHash: '' }
  const { userDataPath, appRoot } = profile
  await writeFile(join(profile.candidateDir, 'orcad-server.js'), FAKE_SERVER)
  await writeFile(join(profile.candidateDir, 'orcad.js'), FAKE_LAUNCHER)
  if (updatedFromCandidate) {
    profile.launcherHash = createHash('sha256').update(FAKE_LAUNCHER).digest('hex').slice(0, 16)
    await profile.writeRecord({
      previous: CANDIDATE,
      activatedAt: '2099-01-01T00:00:00.000Z'
    })
    await writeFile(join(userDataPath, PROFILE_MEMBER), WRITTEN_AFTER_UPDATE)
  }
  const script = join(userDataPath, 'generation.js')
  await writeFile(script, GENERATION)
  const served: string[] = []
  const generations: ChildProcess[] = []
  const log: string[] = []
  const spawnChild = (spec: ProcessSpec): ChildProcess => {
    const child = spawn(spec.program, spec.args ?? [], {
      cwd: spec.cwd,
      env: spec.env,
      stdio: ['ignore', 'ignore', 'inherit', 'ipc']
    })
    children.push(child)
    return child
  }
  const env = {
    ...process.env,
    ORCA_USER_DATA: userDataPath,
    FAKE_CANDIDATE: candidate,
    ...(profile.launcherHash ? { FAKE_BUILD_HASH: profile.launcherHash } : {}),
    FAKE_INTENT: profile.paths.intent
  }
  let stop = (): void => {}
  const stopped = superviseServeService({
    userDataPath,
    executable: process.execPath,
    appRoot,
    force: false,
    runOnce: () => Promise.reject(new Error('the plain launch must not run')),
    readInstallEvidence: async () => ({ kind: 'clear' }),
    buildIdentity: () => 'build',
    random: () => 0,
    log: (line) => void log.push(line),
    setTimer: (callback) => {
      const timer = setTimeout(callback, 0)
      return () => clearTimeout(timer)
    },
    onStopSignal: (listener) => {
      // A real signal reaches the supervisor's listener and, through the child watcher, the server.
      stop = () => {
        listener()
        currentServeChild()?.stop()
      }
      return () => {}
    },
    orcadUpdate: createSupervisedOrcadUpdate({
      appRoot,
      userDataPath,
      args: { supervise: true },
      baseEnv: env,
      conn: profile.conn,
      host: HOST,
      spawnChild,
      readinessTimeoutMs: 20_000,
      log: (line) => void log.push(line),
      selectBoot,
      cutover: async (options) => {
        const result = await executeSupervisedOrcadCutover(options)
        onSettled?.(result.kind)
        return result
      },
      reexec: () => ({ kind: 'in-slot' }),
      serve: (slot, onChild) => {
        served.push(slot?.version ?? 'base')
        const spec: ProcessSpec = {
          program: process.execPath,
          args: [script],
          env
        }
        const child = spawnChild(spec)
        child.once('message', (message) => {
          if (message === 'generation-ready') {
            generations.push(child)
          }
        })
        onChild(child)
        return superviseForegroundServe({
          spec,
          spawnChild,
          child,
          handoffPath: null,
          expectedHandoff: null
        })
      }
    })
  })
  return {
    ...profile,
    served,
    log,
    stopped,
    stop: () => stop(),
    async generation(n: number): Promise<ChildProcess> {
      await vi.waitFor(() => expect(generations.length).toBeGreaterThanOrEqual(n), {
        timeout: 20_000
      })
      return generations[n - 1]!
    }
  }
}

describe.skipIf(process.platform === 'win32')('supervised server generations', () => {
  it('adopts a committed candidate at once, clears the crash brake, and boots its slot after it crashes', async () => {
    const run = await superviseProfile('healthy')
    const first = await run.generation(1)
    first.send('crash')
    const second = await run.generation(2)
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(true)
    second.send('update')

    // The committed candidate is adopted as the serving generation with no further spawn.
    await vi.waitFor(
      () => {
        expect(existsSync(join(run.userDataPath, 'record-when-serving'))).toBe(true)
        expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(false)
      },
      { timeout: 20_000 }
    )
    const committed = children.at(-1)!
    expect(committed.pid).not.toBe(second.pid)
    expect(alive(committed.pid!)).toBe(true)
    expect(run.served).toEqual([ACTIVE, ACTIVE])
    expect((await run.record()).active).toBe(CANDIDATE)

    process.kill(committed.pid!, 'SIGKILL')
    await run.generation(3)
    expect(run.served).toEqual([ACTIVE, ACTIVE, CANDIDATE])
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(true)

    run.stop()
    expect(await run.stopped).toBe(0)
  })

  it('goes back to the build an update replaced once that update keeps crashing, on the data it has now, and only once', async () => {
    let brakeDuringSwitch = ''
    const run = await superviseProfile(
      'healthy',
      undefined,
      (kind) => {
        if (kind === 'activated') {
          brakeDuringSwitch = readFileSync(serveSupervisorBrakePath(run.userDataPath), 'utf8')
        }
      },
      true
    )
    for (let crash = 1; crash <= 6; crash += 1) {
      ;(await run.generation(crash)).send('crash')
    }
    await vi.waitFor(
      () => {
        expect(existsSync(join(run.userDataPath, 'record-when-serving'))).toBe(true)
        // The build serves a moment before the switch reports back.
        expect(brakeDuringSwitch).not.toBe('')
      },
      { timeout: 20_000 }
    )
    expect(await run.record()).toMatchObject({ active: CANDIDATE, activeAppVersion: '1.4.295' })
    expect(await readFile(join(run.userDataPath, PROFILE_MEMBER), 'utf8')).toBe(
      WRITTEN_AFTER_UPDATE
    )
    // A reboot during the switch must be able to start this server again.
    expect(JSON.parse(brakeDuringSwitch)).toMatchObject({ failures: [], gaveUp: null })
    // Names the version a self-updating server must not take again.
    expect(await run.notice()).toMatchObject({ targetVersion: '1.4.300' })

    // It must not bounce between two builds that both crash.
    process.kill(children.at(-1)!.pid!, 'SIGKILL')
    for (let crash = 7; crash <= 11; crash += 1) {
      ;(await run.generation(crash)).send('crash')
    }
    expect(await run.stopped).toBe(0)
    expect((await run.record()).active).toBe(CANDIDATE)
  })

  it('stops with everything as the update left it when the earlier build cannot serve that data', async () => {
    const run = await superviseProfile('changes-state', undefined, undefined, true)
    for (let crash = 1; crash <= 6; crash += 1) {
      ;(await run.generation(crash)).send('crash')
    }
    expect(await run.stopped).toBe(0)
    expect(run.log.join('\n')).toContain('Could not go back to 1.4.295')
    expect((await run.record()).active).toBe(ACTIVE)
    expect(await readFile(join(run.userDataPath, PROFILE_MEMBER), 'utf8')).toBe(
      WRITTEN_AFTER_UPDATE
    )
    expect(existsSync(run.paths.fence)).toBe(false)
  })

  it('stops and waits for a committed server when the stop lands before anything has taken it over', async () => {
    const stopNow: { run?: () => void } = {}
    const run = await superviseProfile('healthy', undefined, (kind) => {
      if (kind === 'activated') {
        stopNow.run?.()
      }
    })
    stopNow.run = run.stop
    const first = await run.generation(1)
    first.send('crash')
    const second = await run.generation(2)
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(true)
    second.send('update')

    expect(await run.stopped).toBe(0)

    const committed = children.at(-1)!
    expect((await run.record()).active).toBe(CANDIDATE)
    expect(committed.pid).not.toBe(second.pid)
    expect(alive(committed.pid!)).toBe(false)
    expect(run.served).toEqual([ACTIVE, ACTIVE])
    // The update did commit, so the earlier crash no longer counts against the new build.
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(false)
  })

  it('waits out a held activation fence before starting anything and counts no failure for it', async () => {
    let held = 2
    const run = await superviseProfile('unhealthy', async (options) =>
      held-- > 0
        ? {
            kind: 'blocked',
            code: 'orcad_boot_fence_held',
            slot: null,
            retry: true,
            diagnostic: 'Another run holds the activation fence.'
          }
        : selectSupervisedOrcadBoot(options)
    )

    await run.generation(1)
    expect(run.served).toEqual([ACTIVE])
    expect(run.log.filter((line) => line.includes('holds the activation fence'))).toHaveLength(2)
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(false)

    run.stop()
    expect(await run.stopped).toBe(0)
  })

  it('boots the active slot in plain foreground serve, handles a cutover, and exits immediately on crash without looping', async () => {
    const profile = await createCandidateProfile()
    await writeFile(join(profile.candidateDir, 'orcad-server.js'), FAKE_SERVER)
    await writeFile(join(profile.candidateDir, 'orcad.js'), FAKE_LAUNCHER)
    const script = join(profile.userDataPath, 'generation.js')
    await writeFile(script, GENERATION)
    const served: string[] = []
    const generations: ChildProcess[] = []
    const spawnChild = (spec: ProcessSpec): ChildProcess => {
      const child = spawn(spec.program, spec.args ?? [], {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ['ignore', 'ignore', 'inherit', 'ipc']
      })
      children.push(child)
      return child
    }
    const env = {
      ...process.env,
      ORCA_USER_DATA: profile.userDataPath,
      FAKE_CANDIDATE: 'healthy',
      FAKE_INTENT: profile.paths.intent
    }
    let stop: (() => void) | undefined
    const orcadUpdate = createSupervisedOrcadUpdate({
      appRoot: profile.appRoot,
      userDataPath: profile.userDataPath,
      args: { noPairing: true },
      baseEnv: env,
      conn: profile.conn,
      host: HOST,
      spawnChild,
      readinessTimeoutMs: 20_000,
      reexec: () => ({ kind: 'in-slot' }),
      serve: (slot, onChild) => {
        served.push(slot?.version ?? 'base')
        const spec: ProcessSpec = { program: process.execPath, args: [script], env }
        const child = spawnChild(spec)
        child.once('message', (message) => {
          if (message === 'generation-ready') {
            generations.push(child)
          }
        })
        onChild(child)
        return superviseForegroundServe({
          spec,
          spawnChild,
          child,
          handoffPath: null,
          expectedHandoff: null
        })
      }
    })

    const running = runForegroundOrcadServe(orcadUpdate, (listener) => {
      stop = () => {
        listener()
        currentServeChild()?.stop()
      }
      return () => {}
    })

    await vi.waitFor(() => expect(generations).toHaveLength(1), { timeout: 20_000 })
    expect(served).toEqual([ACTIVE])
    generations[0]!.send('update')

    await vi.waitFor(
      () => expect(existsSync(join(profile.userDataPath, 'record-when-serving'))).toBe(true),
      { timeout: 20_000 }
    )
    const committed = children.at(-1)!
    expect((await profile.record()).active).toBe(CANDIDATE)

    // Stopping the adopted server exits cleanly without spawning another generation or creating a brake.
    stop?.()
    expect(await running).toBe(0)
    expect(served).toEqual([ACTIVE])
    expect(alive(committed.pid!)).toBe(false)
    expect(existsSync(serveSupervisorBrakePath(profile.userDataPath))).toBe(false)

    // A later crash in plain foreground serve exits with its exit code immediately instead of looping.
    const crashUpdate = createSupervisedOrcadUpdate({
      appRoot: profile.appRoot,
      userDataPath: profile.userDataPath,
      args: { noPairing: true },
      baseEnv: env,
      conn: profile.conn,
      host: HOST,
      spawnChild,
      reexec: () => ({ kind: 'in-slot' }),
      serve: (slot, onChild) => {
        served.push(slot?.version ?? 'base')
        const spec: ProcessSpec = { program: process.execPath, args: [script], env }
        const child = spawnChild(spec)
        child.once('message', (message) => {
          if (message === 'generation-ready') {
            child.send('crash')
          }
        })
        onChild(child)
        return superviseForegroundServe({
          spec,
          spawnChild,
          child,
          handoffPath: null,
          expectedHandoff: null
        })
      }
    })
    expect(await runForegroundOrcadServe(crashUpdate, () => () => {})).toBe(7)
    expect(served).toEqual([ACTIVE, CANDIDATE])
  })

  it('fails fast in plain foreground serve when activation boot is blocked instead of sleeping', async () => {
    const profile = await createCandidateProfile()
    const log: string[] = []
    const orcadUpdate = createSupervisedOrcadUpdate({
      appRoot: profile.appRoot,
      userDataPath: profile.userDataPath,
      args: { noPairing: true },
      baseEnv: process.env,
      conn: profile.conn,
      host: HOST,
      spawnChild: () => {
        throw new Error('must not spawn')
      },
      log: (line) => void log.push(line),
      selectBoot: async () => ({
        kind: 'blocked',
        code: 'orcad_boot_fence_held',
        slot: null,
        retry: true,
        diagnostic: 'Another run holds the activation fence.'
      }),
      serve: () => Promise.reject(new Error('must not serve'))
    })

    expect(await runForegroundOrcadServe(orcadUpdate, () => () => {})).toBe(1)
    expect(log).toContain('[serve] Another run holds the activation fence.')
  })

  it('boots the base build in plain foreground serve when a newer manual base outranks the active slot', async () => {
    const profile = await createProfile({ baseAppVersion: '1.5.0' })
    const served: string[] = []
    const orcadUpdate = createSupervisedOrcadUpdate({
      appRoot: profile.appRoot,
      userDataPath: profile.userDataPath,
      args: { noPairing: true },
      baseEnv: process.env,
      conn: profile.conn,
      host: HOST,
      spawnChild: () => {
        throw new Error('must not spawn candidate')
      },
      serve: async (slot) => {
        served.push(slot?.version ?? 'base')
        return 0
      }
    })

    expect(await runForegroundOrcadServe(orcadUpdate, () => () => {})).toBe(0)
    expect(served).toEqual(['base'])
  })

  it('strips conflicting pairing offer flags from foreground replacement args so serve option validation succeeds', () => {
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

    const mobileReplacement = foregroundReplacementServeArgs(mobileInitial)
    expect(mobileReplacement.force).toBe(false)
    expect(
      getServeOptionValidationError({
        bind: mobileReplacement.bind,
        noPairing: mobileReplacement.noPairing === true,
        mobilePairing: mobileReplacement.mobilePairing === true,
        grantDesktopControl: mobileReplacement.grantDesktopControl,
        allowPublic: mobileReplacement.allowPublic,
        refusePublic: mobileReplacement.refusePublic,
        recipeJson: false,
        projectRoot: null
      })
    ).toBeNull()
    expect(orcadServeArgs(mobileReplacement)).toContain('--no-pairing')
    expect(orcadServeArgs(mobileReplacement)).not.toContain('--mobile-pairing')

    const desktopControlReplacement = foregroundReplacementServeArgs(desktopControlInitial)
    expect(desktopControlReplacement.force).toBe(false)
    expect(
      getServeOptionValidationError({
        bind: desktopControlReplacement.bind,
        noPairing: desktopControlReplacement.noPairing === true,
        mobilePairing: desktopControlReplacement.mobilePairing === true,
        grantDesktopControl: desktopControlReplacement.grantDesktopControl,
        allowPublic: desktopControlReplacement.allowPublic,
        refusePublic: desktopControlReplacement.refusePublic,
        recipeJson: false,
        projectRoot: null
      })
    ).toBeNull()
    expect(orcadServeArgs(desktopControlReplacement)).toContain('--no-pairing')
    expect(orcadServeArgs(desktopControlReplacement)).not.toContain('--grant-desktop-control')
  })

  it('exits nonzero in plain foreground serve when a failed cutover leaves the journal fenced', async () => {
    const profile = await createCandidateProfile()
    const log: string[] = []
    const orcadUpdate = createSupervisedOrcadUpdate({
      appRoot: profile.appRoot,
      userDataPath: profile.userDataPath,
      args: { noPairing: true },
      baseEnv: process.env,
      conn: profile.conn,
      host: HOST,
      spawnChild: () => {
        throw new Error('must not spawn candidate')
      },
      log: (line) => void log.push(line),
      reexec: () => ({ kind: 'in-slot' }),
      cutover: async () => ({
        kind: 'fenced',
        reason: 'Previous profile state could not be restored because another server holds it.'
      }),
      serve: async () => 0
    })

    expect(await runForegroundOrcadServe(orcadUpdate, () => () => {})).toBe(1)
    expect(log.some((line) => line.includes('Stopping supervision:'))).toBe(true)
  })

  it('records Bun-to-Node fallback on paired Bun early crash in foreground serve without restarting or swallowing exit code', async () => {
    const profile = await createProfile()
    const bunVersion = '0.1.0+dddddddddddd'
    const bunDir = join(profile.userDataPath, '.orca-remote', `orcad-${bunVersion}`)
    await mkdir(join(bunDir, 'out', 'cli'), { recursive: true })
    for (const artifact of ORCAD_STANDALONE_TARBALL_CORE_ARTIFACTS) {
      const target = join(bunDir, artifact)
      await mkdir(join(target, '..'), { recursive: true })
      await writeFile(target, artifact === ORCAD_STANDALONE_POSIX_EXECUTABLE ? '#!/bin/sh\n' : '')
      if (artifact === ORCAD_STANDALONE_POSIX_EXECUTABLE) {
        await chmod(target, 0o755)
      }
    }
    await writeFile(join(bunDir, '.install-complete'), '')
    await profile.writeRecord({ active: bunVersion, activeAppVersion: '1.4.300' })
    const fallbackPath = join(profile.userDataPath, '.orca-remote', ORCAD_RUNTIME_FALLBACK_FILENAME)
    await writeFile(
      fallbackPath,
      JSON.stringify({
        schemaVersion: 1,
        pairs: [{ bun: bunVersion, node: ACTIVE, bunRuntime: '1.2.0' }],
        crashes: [],
        failed: null
      })
    )

    const script = join(profile.userDataPath, 'generation.js')
    await writeFile(script, GENERATION)
    const served: string[] = []
    const spawnChild = (spec: ProcessSpec): ChildProcess => {
      const child = spawn(spec.program, spec.args ?? [], {
        cwd: spec.cwd,
        env: spec.env,
        stdio: ['ignore', 'ignore', 'inherit', 'ipc']
      })
      children.push(child)
      return child
    }
    const env = { ...process.env, ORCA_USER_DATA: profile.userDataPath }
    const makeController = () =>
      createSupervisedOrcadUpdate({
        appRoot: profile.appRoot,
        userDataPath: profile.userDataPath,
        args: { noPairing: true },
        baseEnv: env,
        conn: profile.conn,
        host: HOST,
        spawnChild,
        reexec: () => ({ kind: 'in-slot' }),
        serve: (slot, onChild) => {
          served.push(slot?.version ?? 'base')
          const spec: ProcessSpec = { program: process.execPath, args: [script], env }
          const child = spawnChild(spec)
          child.once('message', (message) => {
            if (message === 'generation-ready') {
              child.send('crash')
            }
          })
          onChild(child)
          return superviseForegroundServe({
            spec,
            spawnChild,
            child,
            handoffPath: null,
            expectedHandoff: null
          })
        }
      })

    // First early crash records the crash and exits immediately.
    expect(await runForegroundOrcadServe(makeController(), () => () => {})).toBe(7)
    expect(served).toEqual([bunVersion])

    // Second early crash hits the fallback threshold, records Node fallback for the next run, and still exits 7 without restarting.
    expect(await runForegroundOrcadServe(makeController(), () => () => {})).toBe(7)
    expect(served).toEqual([bunVersion, bunVersion])
    const saved = JSON.parse(await readFile(fallbackPath, 'utf8'))
    expect(saved.failed).toMatchObject({ bun: bunVersion, bunRuntime: '1.2.0' })
  })

  it('loads the supervised update controller on Linux arm64 tarballs and refuses unsupported architectures', async () => {
    const profile = await createProfile({
      versionFile: 'orca 1.5.0\norcad 0.1.0+111111111111\nnode 24.22.3\ntarget linux-arm64-glibc\n'
    })
    const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')
    const originalArch = Object.getOwnPropertyDescriptor(process, 'arch')
    const withProcess = async <T>(
      platform: NodeJS.Platform,
      arch: string,
      run: () => Promise<T>
    ): Promise<T> => {
      Object.defineProperty(process, 'platform', { value: platform, configurable: true })
      Object.defineProperty(process, 'arch', { value: arch, configurable: true })
      try {
        return await run()
      } finally {
        if (originalPlatform) {
          Object.defineProperty(process, 'platform', originalPlatform)
        }
        if (originalArch) {
          Object.defineProperty(process, 'arch', originalArch)
        }
      }
    }
    const served: string[] = []
    const baseOptions = {
      executable: join(profile.appRoot, 'bin', 'orca-ide'),
      appRoot: profile.appRoot,
      userDataPath: profile.userDataPath,
      args: { supervise: true },
      serve: async (slot: { version: string } | null) => {
        served.push(slot?.version ?? 'base')
        return 0
      }
    }

    expect(
      await withProcess('linux', 'riscv64', () => loadSupervisedOrcadUpdate(baseOptions))
    ).toBeNull()
    expect(
      await withProcess('darwin', 'arm64', () => loadSupervisedOrcadUpdate(baseOptions))
    ).toBeNull()

    const arm64Controller = await withProcess('linux', 'arm64', () =>
      loadSupervisedOrcadUpdate(baseOptions)
    )
    expect(arm64Controller).not.toBeNull()
    try {
      expect(await arm64Controller!.runGeneration(null)).toBe(0)
      expect(served).toEqual(['base'])
    } finally {
      await arm64Controller?.close()
    }
  })
})
