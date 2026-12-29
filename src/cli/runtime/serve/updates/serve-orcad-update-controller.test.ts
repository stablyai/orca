import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { superviseServeService } from '../supervision/serve-supervised-service'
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
  HOST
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

afterEach(() => resetSupervisedServeStop())

/** The real service loop and the real cutover over a real profile; only the server processes are stand-ins. */
async function superviseProfile(
  candidate: 'healthy' | 'unhealthy',
  selectBoot?: typeof selectSupervisedOrcadBoot,
  /** Runs as a cutover returns, before the service loop sees the result. */
  onSettled?: (kind: string) => void
) {
  const profile = await createCandidateProfile()
  const { userDataPath, appRoot } = profile
  await writeFile(join(profile.candidateDir, 'orcad-server.js'), FAKE_SERVER)
  await writeFile(join(profile.candidateDir, 'orcad.js'), FAKE_LAUNCHER)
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
})
