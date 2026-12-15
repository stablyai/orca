/**
 * A supervised standalone server's generations: which build boots and how a cutover it asked for is
 * settled.
 */
import type { ChildProcess } from 'node:child_process'
import { spawnProcess } from '@topo/process-host'
import type { ProcessSpec } from '@topo/process-host/process-spec'
import {
  createLocalTopodHostTransport,
  getRemoteHostPlatform
} from '../../../../main/managed-server/topod-serve-update-runtime'
import { redactingSpawn, shouldRedactSupervisedStdout } from '../startup/serve-pairing-redaction'
import { serveSignalExitError } from '../startup/serve-signal-exit-diagnostic'
import { supervisedStopSignal } from '../supervision/serve-supervised-stop'
import { standbyDelayMs } from '../supervision/serve-supervisor-brake'
import { executeSupervisedTopodCutover, type RunningTopodCandidate } from './serve-topod-activation'
import { stopServeChildAndWait } from './serve-topod-candidate-launch'
import type { ServeChildExit } from './serve-topod-pending-intent'
import { reexecSupervisorIntoSlot } from './serve-topod-slot-reexec'
import {
  readBaseTarballManifest,
  selectSupervisedTopodBoot,
  type ResolvedActiveTopodSlot,
  type SupervisedTopodBootBlocked
} from './serve-topod-slot-selection'
import { superviseForegroundServe } from './serve-update-supervisor'

export type SupervisedTopodOutcome =
  /** The exit is an ordinary one for the service loop to judge. */
  | 'none'
  | 'stop'
  /** Start the next generation now, without counting a failure. */
  | 'again'
  | 'activated'

export type SupervisedTopodUpdate = {
  /** Runs one server generation to its exit and settles the cutover it asked for, if any. */
  runGeneration: () => Promise<number>
  /** What the last generation's exit means; read once per run. */
  takeOutcome: () => SupervisedTopodOutcome
  /** Stops and waits for a committed server no generation has taken over yet, so a stop leaves none behind. */
  close: () => Promise<void>
}

type CutoverOptions = Parameters<typeof executeSupervisedTopodCutover>[0]

export function createSupervisedTopodUpdate(
  options: Omit<CutoverOptions, 'exit' | 'log'> & {
    /** Starts the selected slot, or the base build for null, owned over IPC; `onChild` sees the process it spawned. */
    serve: (
      slot: ResolvedActiveTopodSlot | null,
      onChild: (child: ChildProcess) => void
    ) => Promise<number>
    log?: (line: string) => void
    random?: () => number
    selectBoot?: typeof selectSupervisedTopodBoot
    reexec?: typeof reexecSupervisorIntoSlot
    cutover?: typeof executeSupervisedTopodCutover
  }
): SupervisedTopodUpdate {
  const { appRoot, userDataPath, conn, host } = options
  const log = options.log ?? ((line: string) => process.stderr.write(`${line}\n`))
  const random = options.random ?? Math.random
  const stopped = (): boolean => supervisedStopSignal().aborted
  let outcome: SupervisedTopodOutcome = 'none'
  let adopt: RunningTopodCandidate | null = null
  let blockedAttempt = 0

  const pause = (ms: number, until: AbortSignal): Promise<void> =>
    new Promise((resolvePause) => {
      const done = (): void => {
        clearTimeout(timer)
        until.removeEventListener('abort', done)
        resolvePause()
      }
      const timer = setTimeout(done, ms)
      until.addEventListener('abort', done, { once: true })
      if (until.aborted) {
        done()
      }
    })

  /** Runs after every exit, even a signal or a stop, so a refusal can clear any pending request on the record instead of leaving it. */
  const settle = async (exit: ServeChildExit): Promise<void> => {
    const result = await (options.cutover ?? executeSupervisedTopodCutover)({
      ...options,
      exit,
      log
    })
    switch (result.kind) {
      case 'none':
        return
      case 'activated':
        adopt = result.running
        outcome = 'activated'
        return
      case 'rolled-back':
        outcome = 'again'
        return
      case 'interrupted':
        outcome = 'stop'
        return
      case 'fenced':
        log(`[serve] Stopping supervision: ${result.reason}`)
        outcome = 'stop'
        return
      case 'unresolved':
        log(`[serve] ${result.reason}`)
        outcome = 'again'
    }
  }

  const blocked = async (boot: SupervisedTopodBootBlocked): Promise<number> => {
    log(`[serve] ${boot.diagnostic}`)
    if (!boot.retry) {
      outcome = 'stop'
      return 0
    }
    const delayMs = standbyDelayMs(blockedAttempt++, random)
    log(`[serve] Checking the server's activation state again in ${Math.round(delayMs / 1000)}s.`)
    await pause(delayMs, supervisedStopSignal())
    outcome = 'again'
    return 0
  }

  const runGeneration = async (): Promise<number> => {
    outcome = 'none'
    const exit: ServeChildExit = { pid: null, code: null, signal: null }
    const adopted = adopt
    adopt = null
    const watch = (child: ChildProcess): void => {
      exit.pid = child.pid ?? null
      child.once('exit', (code, signal) => Object.assign(exit, { code, signal }))
    }
    let code: number
    try {
      if (adopted) {
        code = await superviseAdopted(adopted, options.spawnChild, watch, exit)
      } else {
        const boot = await (options.selectBoot ?? selectSupervisedTopodBoot)({
          appRoot,
          userDataPath,
          conn,
          host,
          log
        })
        if (stopped()) {
          return 0
        }
        if (boot.kind === 'blocked') {
          return await blocked(boot)
        }
        let slot: ResolvedActiveTopodSlot | null = null
        if (boot.kind === 'active') {
          const moved = (options.reexec ?? reexecSupervisorIntoSlot)({
            slot: boot.slot,
            baseAppRoot: appRoot
          })
          if (moved.kind === 'blocked') {
            return await blocked(moved)
          }
          if (moved.kind === 'reexeced') {
            outcome = 'stop'
            return 0
          }
          slot = boot.slot
        }
        blockedAttempt = 0
        code = await options.serve(slot, watch)
      }
    } catch (error) {
      // A server ended by a signal may still have left a request that must be refused on the record.
      await settle(exit)
      if (outcome === 'none') {
        throw error
      }
      return 0
    }
    await settle(exit)
    return code
  }

  return {
    runGeneration,
    takeOutcome: () => {
      const taken = outcome
      outcome = 'none'
      return taken
    },
    close: async () => {
      const running = adopt
      adopt = null
      if (running) {
        running.handoff.release()
        await stopServeChildAndWait(running.child)
      }
    }
  }
}

/** A committed candidate is already serving: ordinary supervision attaches to it instead of spawning. */
async function superviseAdopted(
  running: RunningTopodCandidate,
  spawnChild: (spec: ProcessSpec) => ChildProcess,
  watch: (child: ChildProcess) => void,
  exit: ServeChildExit
): Promise<number> {
  const { spec, child, handoff } = running
  const ended = handoff.observedExit()
  if (ended) {
    handoff.release()
    Object.assign(exit, { pid: child.pid ?? null, ...ended })
    if (ended.code === null) {
      throw serveSignalExitError(ended.signal)
    }
    return ended.code
  }
  watch(child)
  const supervised = superviseForegroundServe({
    spec,
    spawnChild,
    child,
    handoffPath: null,
    expectedHandoff: null
  })
  handoff.release()
  return supervised
}

/** Composes the update controller for a Linux server tarball; returns null for every other install. */
export async function createSupervisedTopodUpdateForLaunch(
  options: Omit<CutoverOptions, 'exit' | 'log' | 'conn' | 'host' | 'spawnChild'> & {
    arch: 'x64' | 'arm64'
    serve: (
      slot: ResolvedActiveTopodSlot | null,
      onChild: (child: ChildProcess) => void
    ) => Promise<number>
  }
): Promise<SupervisedTopodUpdate | null> {
  const base = await readBaseTarballManifest(options.appRoot)
  if (!base || base.runtime === 'standalone-bun') {
    return null
  }
  const spawnChild = shouldRedactSupervisedStdout(true)
    ? redactingSpawn(spawnProcess)
    : spawnProcess
  return createSupervisedTopodUpdate({
    ...options,
    conn: createLocalTopodHostTransport(),
    host: getRemoteHostPlatform(`linux-${options.arch}`),
    spawnChild
  })
}
