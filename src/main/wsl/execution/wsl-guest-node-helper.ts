import { access } from 'node:fs/promises'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import {
  GUEST_TASK_RUNNING,
  type GuestHistoryTaskName,
  type GuestTaskName
} from '#shared/runtime/guest-program'
import { endUnprovenHistoryRuns } from '../guest-program/guest-program-history-runs'
import { startGuestTask, type GuestTaskAttempt } from '../guest-program/guest-program-task'
import { wslGuestHelpersHost } from '../guest-program/wsl-guest-program-host'
import { ensureWslPinnedRuntime } from './wsl-pinned-runtime'
import { relayBundleCandidates } from './relay-bundle-paths'
import { describeWslProcessFailure } from './wsl-process-failure'
import { runWslProcess, type WslResult, type WslSpec } from './wsl-runner'

function runGuestProcess(
  distro: string,
  spec: WslSpec,
  timeoutMs = 15_000,
  maxOutputBytes = 256 * 1024
): Promise<WslResult> {
  return runWslProcess({ ...spec, distro, timeoutMs, maxOutputBytes })
}

async function runGuest(...run: Parameters<typeof runGuestProcess>): Promise<string> {
  const [distro] = run
  const result = await runGuestProcess(...run)
  if (result.code !== 0 || result.timedOut) {
    throw new WslGuestRunError(`WSL ${distro}: ${describeWslProcessFailure(result)}`, result.code)
  }
  return result.stdout.trim()
}

/** A guest command that ran and failed, as opposed to a distro that was stopped before it ran. */
class WslGuestRunError extends Error {
  readonly code: number | null
  constructor(message: string, code: number | null) {
    super(message)
    this.code = code
  }
}

// `env` exits 127 when the cached pinned Node is gone (its cache cleared, or on tmpfs).
const COMMAND_NOT_FOUND_EXIT_CODE = 127

async function findBundledHelper(filename: string): Promise<string | null> {
  for (const directory of relayBundleCandidates('wsl')) {
    const candidate = join(directory, filename)
    if (
      await access(candidate).then(
        () => true,
        () => false
      )
    ) {
      return candidate
    }
  }
  return null
}

// Per distro: the pinned Node and each helper's guest path, so a warm run is one wsl.exe, not six.
const resolvedGuests = new Map<string, { node: string; helpers: Map<string, string> }>()

type WslGuestHelperArgs = {
  distro: string
  helperFilename: string
  /** Names the helper in the error when the bundle lacks it. */
  helperLabel: string
  helperArgs: readonly string[]
  input?: string
  timeoutMs: number
  maxOutputBytes?: number
  /** Throws once the distro stopped; `wsl -d` would boot it again. */
  requireRunning?: () => Promise<void>
}

/**
 * The same helper as a task of the guest helpers, tried first where they are installed. Only for a
 * helper that is safe to run again after it stopped at any point: a failure repeats it on Node.
 */
export type RepeatableGuestTask = {
  name: Exclude<GuestTaskName, GuestHistoryTaskName>
  succeeded: (stdout: string) => boolean
}

/**
 * A helper that moves conversations. Node runs it only when its Bun run never began; after that the
 * caller gets the failure, and the next run is on Node.
 */
export type HistoryGuestTask = {
  name: GuestHistoryTaskName
  /** Whether it ran to its end, also when that end is a refusal. */
  answered: (code: number, stdout: string) => boolean
}

/** Runs a bundled guest helper inside the distro, on Orca's pinned Node by default; returns its stdout. */
export async function runWslGuestNodeHelper(
  args: WslGuestHelperArgs & { task?: RepeatableGuestTask | HistoryGuestTask }
): Promise<string> {
  const host = wslGuestHelpersHost(args.distro)
  if (args.task && 'answered' in args.task) {
    await endUnprovenHistoryRuns(host)
  }
  const pending = args.task && startGuestTask(host, args.task.name)
  if (!args.task || !pending) {
    return runOnPinnedNode(args)
  }
  const launch = await pending
  const controller = new AbortController()
  const attempt = launch.attempt(() => controller.abort())
  if (attempt) {
    const stdout = await runGuestTaskAttempt(args, args.task, attempt, controller.signal)
    if (stdout !== null) {
      return stdout
    }
  }
  const startedAt = performance.now()
  let ok = false
  try {
    const stdout = await runOnPinnedNode(args)
    ok = isGuestTaskAnswer(args.task, 0, stdout)
    return stdout
  } finally {
    launch.usedCurrent({ ok, durationMs: performance.now() - startedAt })
  }
}

function isGuestTaskAnswer(
  task: RepeatableGuestTask | HistoryGuestTask,
  code: number | null,
  stdout: string
): boolean {
  if (code === null) {
    return false
  }
  return 'answered' in task ? task.answered(code, stdout) : code === 0 && task.succeeded(stdout)
}

/** Null when the helper should run on Node. */
async function runGuestTaskAttempt(
  args: WslGuestHelperArgs,
  task: RepeatableGuestTask | HistoryGuestTask,
  attempt: GuestTaskAttempt,
  signal: AbortSignal
): Promise<string | null> {
  await args.requireRunning?.()
  const result = await runGuestProcess(
    args.distro,
    {
      program: 'sh',
      args: ['-c', attempt.script, 'sh', ...args.helperArgs],
      input: args.input,
      loginPath: 'none',
      onStdout: attempt.read,
      signal
    },
    args.timeoutMs,
    args.maxOutputBytes
  )
  const code = result.timedOut ? null : result.code
  const stdout = taskOutput(result.stdout)
  const ok = isGuestTaskAnswer(task, code, stdout)
  const outcome = await attempt.end({ code, ok })
  if (outcome === 'untouched') {
    return null
  }
  if (outcome === 'finished' && code === 0 && (ok || 'answered' in task)) {
    return stdout
  }
  if (outcome === 'finished' && !('answered' in task)) {
    return null
  }
  throw new WslGuestRunError(`WSL ${args.distro}: ${describeWslProcessFailure(result)}`, code)
}

/** Without the program's own lines: some helpers report problems by printing anything at all. */
function taskOutput(stdout: string): string {
  const marker = `${GUEST_TASK_RUNNING}\n`
  const start = stdout.indexOf(marker)
  return (start === -1 ? stdout : stdout.slice(start + marker.length)).trim()
}

async function runOnPinnedNode(args: WslGuestHelperArgs): Promise<string> {
  const helper = await findBundledHelper(args.helperFilename)
  if (!helper) {
    throw new Error(`The bundled WSL ${args.helperLabel} helper is missing. Reinstall Orca.`)
  }
  const requireRunning = args.requireRunning ?? (async () => {})
  const run = async (spec: WslSpec, timeoutMs?: number) => {
    await requireRunning()
    return runGuest(args.distro, spec, timeoutMs)
  }
  const key = args.distro.toLowerCase()
  const runHelper = async (node: string, guestHelper: string): Promise<string> => {
    await requireRunning()
    return runGuest(
      args.distro,
      {
        program: '/usr/bin/env',
        args: ['-u', 'NODE_OPTIONS', node, guestHelper, ...args.helperArgs],
        input: args.input,
        loginPath: 'none'
      },
      args.timeoutMs,
      args.maxOutputBytes
    )
  }
  const cached = resolvedGuests.get(key)
  const cachedHelper = cached?.helpers.get(helper)
  if (cached && cachedHelper) {
    try {
      return await runHelper(cached.node, cachedHelper)
    } catch (error) {
      // A stopped distro keeps the cache; a helper that failed on its own isn't rerun (that would
      // double a long helper's timeout), but a missing runtime is reinstalled below, once.
      if (!(error instanceof WslGuestRunError)) {
        throw error
      }
      resolvedGuests.delete(key)
      if (error.code !== COMMAND_NOT_FOUND_EXIT_CODE) {
        throw error
      }
    }
  }
  const node = await ensureWslPinnedRuntime(
    run,
    join(getAppEnvironment().getPath('userData'), 'orcad-artifacts'),
    AbortSignal.timeout(180_000)
  )
  const guestHelper = await run({
    program: 'wslpath',
    args: ['-a', '-u', helper],
    loginPath: 'none'
  })
  const entry = resolvedGuests.get(key)
  const resolved = entry?.node === node ? entry : { node, helpers: new Map<string, string>() }
  resolved.helpers.set(helper, guestHelper)
  resolvedGuests.set(key, resolved)
  try {
    return await runHelper(node, guestHelper)
  } catch (error) {
    if (error instanceof WslGuestRunError) {
      resolvedGuests.delete(key)
    }
    throw error
  }
}
