/** Starts an update candidate the supervisor owns from its first instruction, and lets it serve only after a durable commit. */
import type { ChildProcess } from 'node:child_process'
import type { ProcessSpec } from '@orca/process-host/process-spec'
import {
  orcadSupervisorMessage,
  parseOrcadSupervisorMessage,
  type OrcadCandidateBound
} from '../../../../shared/remote-runtime/serve-supervisor/orcad-supervised-update-handoff'
import { errorMessage } from '../../../../shared/errors/error-message'
import type { OrcadActivationExpectation } from '../../../../main/managed-server/activation/orcad-activation-gate'
import {
  evaluateOrcadActivation,
  ORCAD_SHUTDOWN_DEADLINE_MS
} from '../../../../main/managed-server/orcad-serve-update-runtime'
import {
  supervisedStopSignal,
  trackServeChild,
  untrackServeChild
} from '../supervision/serve-supervised-stop'
import { isPaused } from './serve-orcad-bun-watch'

/** Signal delivery and exit reporting take time; escalate only after the server's own deadline has passed. */
const STOP_DELIVERY_MARGIN_MS = 5_000
export const SERVE_CHILD_KILL_AFTER_MS = ORCAD_SHUTDOWN_DEADLINE_MS + STOP_DELIVERY_MARGIN_MS

type ChildExit = { code: number | null; signal: NodeJS.Signals | null }

function exitOf(child: ChildProcess): ChildExit | null {
  return child.exitCode !== null || child.signalCode !== null
    ? { code: child.exitCode, signal: child.signalCode }
    : null
}

/** Asks the server to stop and waits for its exit, forcing it only past its own shutdown deadline. */
export async function stopServeChildAndWait(child: ChildProcess): Promise<void> {
  // A child that never spawned has no pid and emits `error`, never `exit`.
  if (exitOf(child) || child.pid === undefined) {
    return
  }
  await new Promise<void>((resolveExit) => {
    const killTimer = setTimeout(() => child.kill('SIGKILL'), SERVE_CHILD_KILL_AFTER_MS)
    const done = (): void => {
      clearTimeout(killTimer)
      resolveExit()
    }
    // Only `exit` proves the process is gone; a failed signal reports `error` on a live child.
    child.once('exit', done)
    child.kill('SIGTERM')
  })
}

/** Keeps watching a committed candidate until ordinary supervision attaches, so no exit goes unseen. */
export type CandidateSupervisionHandoff = {
  release: () => void
  observedExit: () => ChildExit | null
}

export type ForegroundCandidateResult =
  | {
      outcome: 'activated'
      child: ChildProcess
      bound: OrcadCandidateBound
      handoff: CandidateSupervisionHandoff
    }
  /** `excused`: it was paused, or the supervisor's own step failed, so the build is not to blame. */
  | { outcome: 'rejected'; reason: string; exit?: ChildExit; excused?: boolean }
  | { outcome: 'interrupted' }
  /** The child is stopped but the commit step is still running; the journal decides once `committed` settles. */
  | { outcome: 'commit-pending'; committed: Promise<void> }

export async function launchForegroundCandidate(options: {
  /** Built with this cutover's `candidateTransactionId`. */
  spec: ProcessSpec
  transactionId: string
  spawnChild: (spec: ProcessSpec) => ChildProcess
  expected: OrcadActivationExpectation
  timeoutMs: number
  /** Runs with the child alive but before it may take the profile, e.g. to journal its identity. */
  beforeArm?: (child: ChildProcess) => Promise<void>
  /** Makes the cutover durable; the candidate may serve only after this resolves. */
  commit: (bound: OrcadCandidateBound) => Promise<void>
}): Promise<ForegroundCandidateResult> {
  const { transactionId: txn } = options
  const child = options.spawnChild(options.spec)
  const stopSignal = supervisedStopSignal()
  let exited = exitOf(child)
  const ended = Promise.withResolvers<{ kind: 'exit'; exit: ChildExit } | { kind: 'stopped' }>()
  const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
    exited ??= { code, signal }
    ended.resolve({ kind: 'exit', exit: exited })
  }
  let stopping: Promise<void> | undefined
  const stopChild = (): Promise<void> => (stopping ??= stopServeChildAndWait(child))
  // A stop reaches the child at once in every phase, including while a hook is still running.
  const onStop = (): void => {
    void stopChild()
    ended.resolve({ kind: 'stopped' })
  }
  // An install park stops the child through this handle; it must end the launch exactly as a supervisor stop does.
  const tracked = { pid: child.pid ?? null, stop: onStop }
  child.once('exit', onExit)
  // Unhandled, an error would end the supervisor; only a failed spawn (no pid) means there is no process.
  child.on('error', () => {
    if (child.pid === undefined) {
      onExit(null, null)
    }
  })
  stopSignal.addEventListener('abort', onStop, { once: true })
  trackServeChild(tracked)
  const release = (): void => {
    child.off('exit', onExit)
    stopSignal.removeEventListener('abort', onStop)
    untrackServeChild(tracked)
  }
  let over = false
  let mayStart = false
  const fail = async (result: ForegroundCandidateResult): Promise<ForegroundCandidateResult> => {
    over = true
    await stopChild()
    release()
    return result
  }
  if (exited) {
    onExit(exited.code, exited.signal)
  }
  if (stopSignal.aborted) {
    return fail({ outcome: 'interrupted' })
  }

  let onMessage: ((value: unknown) => void) | undefined
  const bound = new Promise<{ kind: 'bound'; bound: OrcadCandidateBound }>((resolveBound) => {
    onMessage = (value) => {
      const message = parseOrcadSupervisorMessage(value, txn)
      // A report from another process, or relayed for another child, proves nothing about this one.
      if (message?.kind === 'bound' && message.bound.pid === child.pid) {
        resolveBound({ kind: 'bound', bound: message.bound })
      }
    }
    child.on('message', onMessage)
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<{ kind: 'timeout' }>((resolveTimeout) => {
    timer = setTimeout(() => resolveTimeout({ kind: 'timeout' }), options.timeoutMs)
  })
  const send = (kind: 'arm' | 'commit'): void => {
    if (child.connected && !exited) {
      child.send(orcadSupervisorMessage(txn, { kind }), () => {})
    }
  }
  try {
    // The deadline, a stop and the child's exit all bound the pre-arm step too.
    const armed = Promise.resolve(options.beforeArm?.(child)).then(() => {
      if (!over && !stopping) {
        mayStart = true
        send('arm')
      }
      return bound
    })
    armed.catch(() => {})
    const waited = await Promise.race([armed, ended.promise, timedOut])
    if (waited.kind === 'stopped') {
      return await fail({ outcome: 'interrupted' })
    }
    if (waited.kind !== 'bound') {
      const excused =
        waited.kind === 'timeout' &&
        (!mayStart || (child.pid !== undefined && (await isPaused(child.pid))))
      const why =
        waited.kind === 'timeout'
          ? `did not report within ${options.timeoutMs}ms`
          : `exited first (code ${String(waited.exit.code)}, signal ${String(waited.exit.signal)})`
      return await fail({
        outcome: 'rejected',
        reason: `The candidate server ${why}.`,
        excused,
        ...(waited.kind === 'exit' ? { exit: waited.exit } : {})
      })
    }
    const verdict = evaluateOrcadActivation(waited.bound, options.expected)
    if (verdict.decision === 'reject') {
      return await fail({ outcome: 'rejected', reason: verdict.reason })
    }
    if (exited || stopping) {
      return await fail(
        stopping
          ? { outcome: 'interrupted' }
          : {
              outcome: 'rejected',
              reason: 'The candidate server exited before the commit.',
              ...(exited ? { exit: exited } : {})
            }
      )
    }
    // The commit step cannot be abandoned, but a stop, the child's exit and the deadline still end the wait.
    const committed = options.commit(waited.bound)
    const settled = await Promise.race([
      committed.then(() => ({ kind: 'committed' }) as const),
      ended.promise,
      timedOut
    ])
    if (settled.kind !== 'committed' || stopping) {
      // The child must never be told to serve; whether the cutover is durable is the journal's to say.
      committed.catch(() => {})
      return await fail({ outcome: 'commit-pending', committed })
    }
    // Durable from here: a lost acknowledgment or exit is the committed server's to recover from.
    send('commit')
    stopSignal.removeEventListener('abort', onStop)
    return {
      outcome: 'activated',
      child,
      bound: waited.bound,
      handoff: { release, observedExit: () => exited ?? exitOf(child) }
    }
  } catch (error) {
    return await fail({
      outcome: 'rejected',
      // Without a pid the build itself could not be started.
      excused: child.pid !== undefined,
      reason: `The cutover could not be completed: ${errorMessage(error)}`
    })
  } finally {
    clearTimeout(timer)
    if (onMessage) {
      child.off('message', onMessage)
    }
  }
}
