/** Judges how a supervised Bun server ended or stopped answering. Node servers are never watched. */
import { readFile } from 'node:fs/promises'
import type { ChildProcess } from 'node:child_process'
import { SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE } from '#shared/app-lifecycle/launch/single-instance-exit-code'
import type { OrcadBunFailure } from '#shared/remote-runtime/orcad-distribution/orcad-runtime-fallback'
import { ORCAD_STARTUP_READINESS_TIMEOUT_MS } from '#shared/remote-runtime/orcad-distribution/orcad-profile-preflight'
import { ORCAD_EXIT_TERMINALS_NOT_DURABLE } from '#shared/remote-runtime/serve-supervisor/serve-supervised-terminal-durability'
import { ORCAD_EXIT_CONFIGURATION } from '../../../../main/managed-server/orcad-serve-update-runtime'
import { sendRequest } from '../../connection/transport'
import { tryReadMetadata } from '../../profile/metadata'
import type { ServeChildExit } from './serve-orcad-pending-intent'

const PROBE_INTERVAL_MS = 30_000
const PROBE_TIMEOUT_MS = 20_000
const SILENT_AFTER_ANSWER_MS = 2 * 60_000
/** The supervisor itself was asleep or starved this long, so the silence says nothing about the server. */
const STALLED_TICK_MS = PROBE_INTERVAL_MS + PROBE_TIMEOUT_MS + 15_000

// SIGKILL is left out: the kernel's memory killer sends it, and Node needs more memory than Bun.
const CRASH_SIGNALS: ReadonlySet<string> = new Set([
  'SIGABRT',
  'SIGBUS',
  'SIGFPE',
  'SIGILL',
  'SIGSEGV',
  'SIGSYS',
  'SIGTRAP'
])

/** Null for exits someone asked for and those Node would meet too. */
export function bunServerFailure(
  exit: ServeChildExit,
  uptimeMs: number
): Extract<OrcadBunFailure, { kind: 'crash' }> | null {
  if (exit.signal) {
    return CRASH_SIGNALS.has(exit.signal)
      ? { kind: 'crash', reason: `It was ended by ${exit.signal}.`, uptimeMs }
      : null
  }
  if (exit.code === null) {
    return exit.pid === null
      ? { kind: 'crash', reason: 'Its program could not be started.', uptimeMs }
      : null
  }
  return exit.code === 0 ||
    exit.code === SINGLE_INSTANCE_ALREADY_RUNNING_EXIT_CODE ||
    exit.code === ORCAD_EXIT_CONFIGURATION ||
    exit.code === ORCAD_EXIT_TERMINALS_NOT_DURABLE
    ? null
    : { kind: 'crash', reason: `It exited with code ${exit.code}.`, uptimeMs }
}

/** A candidate that never got ready is its own fault, unless it ended the way any runtime might. */
export function candidateFailureIsBuns(exit: Omit<ServeChildExit, 'pid'> | undefined): boolean {
  return !exit || bunServerFailure({ pid: null, ...exit }, 0) !== null
}

async function answers(userDataPath: string, pid: number): Promise<boolean> {
  try {
    const metadata = tryReadMetadata(userDataPath)
    if (metadata?.pid !== pid) {
      return false
    }
    // Any reply, even a refusal, proves the event loop runs.
    await sendRequest(metadata, 'status.get', undefined, PROBE_TIMEOUT_MS)
    return true
  } catch {
    return false
  }
}

/** Paused by a debugger or `kill -STOP`; that is someone's choice, not a hang. */
export async function isPaused(pid: number): Promise<boolean> {
  const stat = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '')
  return /^[Tt]/u.test(stat.slice(stat.lastIndexOf(')') + 2))
}

/** Calls `onSilent` once when a live server has not answered for long enough. Returns the way to stop watching. */
export function watchBunServerAnswers(options: {
  child: ChildProcess
  userDataPath: string
  onSilent: (reason: string) => void
}): () => void {
  const { child, userDataPath } = options
  const { pid } = child
  if (pid === undefined) {
    return () => {}
  }
  let answered = false
  let lastTickAt = performance.now()
  let silentSince = lastTickAt
  let timer: ReturnType<typeof setTimeout> | undefined
  let over = false
  const tick = async (): Promise<void> => {
    const ok = await answers(userDataPath, pid)
    const paused = !ok && (await isPaused(pid))
    if (over) {
      return
    }
    const now = performance.now()
    if (ok || paused || now - lastTickAt > STALLED_TICK_MS) {
      silentSince = now
    }
    answered ||= ok
    lastTickAt = now
    const limit = answered ? SILENT_AFTER_ANSWER_MS : ORCAD_STARTUP_READINESS_TIMEOUT_MS
    if (now - silentSince >= limit) {
      over = true
      options.onSilent(`It stopped answering for ${Math.round((now - silentSince) / 1000)}s.`)
      return
    }
    timer = setTimeout(() => void tick(), PROBE_INTERVAL_MS)
  }
  timer = setTimeout(() => void tick(), PROBE_INTERVAL_MS)
  return () => {
    over = true
    clearTimeout(timer)
  }
}
