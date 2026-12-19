import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import { superviseServeService } from '../supervision/serve-supervised-service'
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
  FAKE_LAUNCHER,
  FAKE_SERVER,
  HOST
} from './testing/supervised-orcad-profile-fixture'

/**
 * One ordinary server generation. It does what the test orders it to: ask for the update and leave,
 * or crash.
 */
const GENERATION = `
const fs = require('node:fs'); const { join } = require('node:path');
const root = process.env.ORCA_USER_DATA, order = join(root, 'order-' + process.pid);
process.on('SIGTERM', () => process.exit(0)); process.on('disconnect', () => process.exit(0));
fs.appendFileSync(join(root, 'generations'), process.pid + '\\n');
setInterval(() => {
  if (!fs.existsSync(order)) return;
  const what = fs.readFileSync(order, 'utf8'); fs.rmSync(order);
  if (what === 'crash') process.exit(7);
  if (what === 'update') { fs.writeFileSync(process.env.FAKE_INTENT, JSON.stringify({ schemaVersion: 1,
    candidateVersion: '${CANDIDATE}', candidateAppVersion: '1.4.301', buildHash: '${BUILD_HASH}', fromVersion: '1.4.300',
    requestedAt: '2026-12-01T00:00:00.000Z', incumbentPid: process.pid })); process.exit(0); }
}, 10);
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
  const lines = (name: string): string[] =>
    existsSync(join(userDataPath, name))
      ? readFileSync(join(userDataPath, name), 'utf8').trim().split('\n')
      : []
  return {
    ...profile,
    served,
    log,
    stopped,
    stop: () => stop(),
    /** Waits for the nth ordinary generation to start and returns its pid. */
    async generation(n: number): Promise<number> {
      await vi.waitFor(() => expect(lines('generations').length).toBeGreaterThanOrEqual(n), {
        timeout: 20_000
      })
      return Number(lines('generations')[n - 1])
    },
    // Renamed into place: a poll between create and write would read '' and drop the order.
    order: (pid: number, what: 'update' | 'crash'): void => {
      const order = join(userDataPath, `order-${pid}`)
      writeFileSync(`${order}.tmp`, what)
      renameSync(`${order}.tmp`, order)
    }
  }
}

describe.skipIf(process.platform === 'win32')('supervised server generations', () => {
  it('restarts the incumbent after a rollback without counting a failure, then sees it crash', async () => {
    const run = await superviseProfile('unhealthy')
    const first = await run.generation(1)
    run.order(first, 'update')

    const second = await run.generation(2)
    expect(existsSync(run.candidateDir)).toBe(true)
    expect(await run.notice()).toMatchObject({ targetVersion: '1.4.301' })
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(false)

    // The supervisor still sees this generation end and records its crash.
    run.order(second, 'crash')
    const third = await run.generation(3)
    expect(run.log.join('\n')).toContain('exited with code 7')
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(true)

    run.stop()
    expect(await run.stopped).toBe(0)
    expect([first, second, third].filter(alive)).toEqual([])
    expect(run.served).toEqual([ACTIVE, ACTIVE, ACTIVE])
  })

  it('adopts a committed candidate at once, clears the crash brake, and boots its slot after it crashes', async () => {
    const run = await superviseProfile('healthy')
    const first = await run.generation(1)
    run.order(first, 'crash')
    const second = await run.generation(2)
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(true)
    run.order(second, 'update')

    // The committed candidate is adopted as the serving generation with no further spawn.
    await vi.waitFor(
      () => {
        expect(existsSync(join(run.userDataPath, 'record-when-serving'))).toBe(true)
        expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(false)
      },
      { timeout: 20_000 }
    )
    const committed = children.at(-1)!
    expect(committed.pid).not.toBe(second)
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
    run.order(first, 'crash')
    const second = await run.generation(2)
    expect(existsSync(serveSupervisorBrakePath(run.userDataPath))).toBe(true)
    run.order(second, 'update')

    expect(await run.stopped).toBe(0)

    const committed = children.at(-1)!
    expect((await run.record()).active).toBe(CANDIDATE)
    expect(committed.pid).not.toBe(second)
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
})
