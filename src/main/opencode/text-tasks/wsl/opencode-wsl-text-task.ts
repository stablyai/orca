import { randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { getAppEnvironment } from '../../../../shared/app-lifecycle/app-environment'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { OPENCODE_WSL_TEXT_TASK_FILENAME } from '../../../../shared/remote-runtime/orcad-distribution/remote-bundle-artifacts'
import { SearchSubprocessLineAccumulator } from '../../../../shared/process-streams/search-subprocess-lines'
import { relayBundleCandidates } from '../../../wsl/execution/relay-bundle-paths'
import { ensureWslPinnedRuntime } from '../../../wsl/execution/wsl-pinned-runtime'
import { startGuestTask, type GuestTaskLaunch } from '../../../wsl/guest-program/guest-program-task'
import { wslGuestHelpersHost } from '../../../wsl/guest-program/wsl-guest-program-host'
import { outsideWslUserAct } from '../../../wsl/discovery/wsl-user-act-scope'
import { runWslProcess, type WslSpec } from '../../../wsl/execution/wsl-runner'
import { describeWslProcessFailure } from '../../../wsl/execution/wsl-process-failure'
import { resolveWslGuestPaths } from '../../../wsl/filesystem/wsl-guest-drive-path'
import { spawnSourceControlAgent } from '../../../text-generation/execution/source-control-agent-launch'
import { killSourceControlAgentProcess } from '../../../text-generation/execution/source-control-agent-termination'
import { MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES } from '../../../text-generation/execution/source-control-generation-limits'
import { waitForProcessExitUntil } from '../../../provider-process/provider-process-exit-deadline'
import type {
  TextGenerationOperation,
  SpawnedSourceControlAgentProcess,
  SpawnSourceControlAgent
} from '../../../text-generation/source-control-text-generation-types'
import { OpenCodeTextTaskError } from '../opencode-owned-text-task'
import {
  OPENCODE_WSL_TEXT_TASK_CLEANUP_MS,
  openCodeWslTextTaskResult,
  type OpenCodeWslTextTaskResult
} from './opencode-wsl-text-task-protocol'

export type OpenCodeWslTextTask = {
  distro: string
  /** The generation target's directory; the guest login shell enters it as existing launches do. */
  cwd: string
  env?: NodeJS.ProcessEnv
  /** Command assignments; the guest applies them after its login rc, as existing launches do. */
  commandEnv?: Record<string, string>
  binary: string
  prefixArgs: readonly string[]
  prompt: string
  runArgs: readonly string[]
  legacyVariantFlag?: boolean
  operation?: TextGenerationOperation
  signal: AbortSignal
  /** Checked here before the guest starts; the guest cannot call back. */
  shouldExecute?: () => boolean
  /** Guest-side deadline backstop for when this process cannot cancel it. */
  timeoutMs: number
}

/** The model may have the request, so only the user may ask again. */
export class OpenCodeTextTaskAnswerLostError extends Error {}

export type OpenCodeWslGuestRuntime = { node: string; helper: string }

export type OpenCodeWslTextTaskDeps = {
  prepare?: (distro: string) => Promise<OpenCodeWslGuestRuntime>
  startTask?: (distro: string) => Promise<GuestTaskLaunch> | null
  spawnAgent?: SpawnSourceControlAgent
  stop?: (child: SpawnedSourceControlAgentProcess) => Promise<void>
  resolveGuestPaths?: typeof resolveWslGuestPaths
}

const PREPARATION_TIMEOUT_MS = 180_000
const PREPARED_TTL_MS = 10 * 60_000
const prepared = new Map<string, { runtime: Promise<OpenCodeWslGuestRuntime>; expires: number }>()
// Only the APIs the bundled task uses; the scanner's SQLite requirement does not apply here.
const GUEST_NODE_PROBE =
  "if(typeof Promise.withResolvers!=='function'||typeof AbortSignal.any!=='function'||typeof AbortSignal.timeout!=='function'||typeof fetch!=='function'||typeof ReadableStream!=='function')process.exit(3);process.stdout.write(process.execPath)"

async function prepareGuestRuntime(distro: string): Promise<OpenCodeWslGuestRuntime> {
  const helper = relayBundleCandidates('wsl')
    .map((directory) => join(directory, OPENCODE_WSL_TEXT_TASK_FILENAME))
    .find(existsSync)
  if (!helper) {
    throw new Error('The bundled WSL OpenCode text task is missing. Reinstall Orca to repair it.')
  }
  const run = async (spec: WslSpec, timeoutMs = 15_000): Promise<string> => {
    const result = await runWslProcess({ ...spec, distro, timeoutMs, maxOutputBytes: 16 * 1024 })
    if (result.code !== 0 || result.timedOut) {
      throw new Error(`WSL ${distro}: ${describeWslProcessFailure(result)}`)
    }
    return result.stdout.trim()
  }
  let node: string | null = null
  try {
    node = await run({ program: 'node', args: ['-e', GUEST_NODE_PROBE], loginPath: 'preferred' })
  } catch {
    // Missing or too old: provision the pinned runtime instead.
  }
  if (!node?.startsWith('/')) {
    node = await ensureWslPinnedRuntime(
      run,
      join(getAppEnvironment().getPath('userData'), 'orcad-artifacts'),
      AbortSignal.timeout(PREPARATION_TIMEOUT_MS)
    )
  }
  return {
    node,
    helper: await run({ program: 'wslpath', args: ['-a', '-u', helper], loginPath: 'none' })
  }
}

/** Shared per distro and bounded on its own, so one cancelled task cannot abort another's install. */
function preparedGuestRuntime(distro: string): Promise<OpenCodeWslGuestRuntime> {
  const key = distro.toLowerCase()
  const entry = prepared.get(key)
  if (entry && entry.expires > Date.now()) {
    return entry.runtime
  }
  const runtime = prepareGuestRuntime(distro)
  prepared.set(key, { runtime, expires: Date.now() + PREPARED_TTL_MS })
  runtime.catch(() => {
    if (prepared.get(key)?.runtime === runtime) {
      prepared.delete(key)
    }
  })
  return runtime
}

/** Waits within the task's own deadline; the shared install keeps its separate bound. */
async function prepareOpenCodeWslTextTask(
  distro: string,
  signal: AbortSignal,
  deps: OpenCodeWslTextTaskDeps = {}
): Promise<OpenCodeWslGuestRuntime> {
  try {
    return await waitForPromiseWithSignal((deps.prepare ?? preparedGuestRuntime)(distro), signal)
  } catch (error) {
    if (signal.aborted) {
      throw signal.reason
    }
    throw new OpenCodeTextTaskError('startup', { cause: error })
  }
}

async function guestArgs(
  input: OpenCodeWslTextTask,
  signal: AbortSignal,
  deps: OpenCodeWslTextTaskDeps
): Promise<[string[], string[]]> {
  try {
    const all = await (deps.resolveGuestPaths ?? resolveWslGuestPaths)(
      input.distro,
      [...input.prefixArgs, ...input.runArgs],
      signal
    )
    return [all.slice(0, input.prefixArgs.length), all.slice(input.prefixArgs.length)]
  } catch (error) {
    if (signal.aborted) {
      throw signal.reason
    }
    throw new OpenCodeTextTaskError('startup', { cause: error })
  }
}

export async function runOpenCodeWslTextTask(
  input: OpenCodeWslTextTask,
  deps: OpenCodeWslTextTaskDeps = {}
): Promise<string> {
  const startedAt = Date.now()
  const { signal } = input
  const launch = await (deps.startTask ?? startTextTask)(input.distro)
  const guest = launch && (await runOnGuestHelpers(input, startedAt, deps, launch))
  if (guest) {
    return taskText(guest, signal)
  }
  const runtime = await prepareOpenCodeWslTextTask(input.distro, signal, deps)
  signal.throwIfAborted()
  const currentStartedAt = performance.now()
  // The helper Node starts without the user's startup options; OpenCode's login shell restores them.
  const run = await runGuestTextTask(input, startedAt, deps, {
    binary: '/usr/bin/env',
    args: ['-u', 'NODE_OPTIONS', runtime.node, runtime.helper]
  })
  launch?.usedCurrent({
    ok: isBlameless(run, signal),
    durationMs: performance.now() - currentStartedAt
  })
  if (!run.result && !signal.aborted) {
    // The guest never answered; its prepared runtime may be gone.
    prepared.delete(input.distro.toLowerCase())
  }
  return taskText(run, signal)
}

function startTextTask(distro: string): Promise<GuestTaskLaunch> | null {
  const host = wslGuestHelpersHost(distro)
  // The click may start the distro for the text, not for a later check after the user stopped it.
  const mayRun = (): Promise<boolean> => outsideWslUserAct(host.mayRun)
  return startGuestTask({ ...host, mayRun }, 'opencode-text-task')
}

type GuestTextTaskRun = {
  result: OpenCodeWslTextTaskResult | undefined
  code: number | null
  mayHaveSent?: boolean
}

function isBlameless({ result }: GuestTextTaskRun, signal: AbortSignal): boolean {
  return result?.ok === true || signal.aborted
}

/** Null when the task never began, so running it on Node cannot ask the model twice. */
async function runOnGuestHelpers(
  input: OpenCodeWslTextTask,
  startedAt: number,
  deps: OpenCodeWslTextTaskDeps,
  launch: GuestTaskLaunch
): Promise<GuestTextTaskRun | null> {
  const hang = new AbortController()
  const attempt = launch.attempt(() => hang.abort())
  if (!attempt) {
    return null
  }
  const run = await runGuestTextTask(
    input,
    startedAt,
    deps,
    { binary: 'sh', args: ['-c', attempt.script] },
    { read: attempt.read, signal: hang.signal }
  )
  const outcome = await attempt.end({ code: run.code, ok: isBlameless(run, input.signal) })
  if (outcome !== 'untouched' || run.result) {
    return { ...run, mayHaveSent: outcome !== 'untouched' }
  }
  input.signal.throwIfAborted()
  return null
}

function taskText({ result, code, mayHaveSent }: GuestTextTaskRun, signal: AbortSignal): string {
  if (result?.ok) {
    return result.text
  }
  if (signal.aborted) {
    throw signal.reason
  }
  if (result && result.stage !== 'aborted') {
    throw new OpenCodeTextTaskError(result.stage)
  }
  // A helper that exits 0 ran to its end.
  if (mayHaveSent || code === 0) {
    throw new OpenCodeTextTaskAnswerLostError()
  }
  throw new OpenCodeTextTaskError('startup')
}

async function runGuestTextTask(
  input: OpenCodeWslTextTask,
  startedAt: number,
  deps: OpenCodeWslTextTaskDeps,
  command: { binary: string; args: string[] },
  start?: { read: (chunk: Buffer) => void; signal: AbortSignal }
): Promise<GuestTextTaskRun> {
  const { signal } = input
  // Existing WSL launches translate Windows paths in every argument, e.g. `--file C:\x`.
  const [prefixArgs, runArgs] = await guestArgs(input, signal, deps)
  if (input.shouldExecute?.() === false) {
    throw new OpenCodeTextTaskError('superseded')
  }
  const nonce = randomBytes(16).toString('hex')
  let child: SpawnedSourceControlAgentProcess
  try {
    child = (deps.spawnAgent ?? spawnSourceControlAgent)({
      ...command,
      cwd: input.cwd,
      env: input.env,
      wslDistro: input.distro,
      stdinMode: 'pipe',
      useCwdForNative: true
    })
  } catch (error) {
    throw new OpenCodeTextTaskError('startup', { cause: error })
  }
  const exited = new Promise<void>((resolve) => child.once('close', () => resolve()))
  let result: OpenCodeWslTextTaskResult | undefined
  let stopped = false
  // Login-shell rc output shares stdout; only the nonce-prefixed line is the guest's result.
  const lines = new SearchSubprocessLineAccumulator(
    MAX_SOURCE_CONTROL_AGENT_OUTPUT_BYTES,
    'discard'
  )
  child.stdout?.on('data', (chunk: Buffer) => {
    start?.read(chunk)
    if (result) {
      return
    }
    lines.push(chunk, (line) => {
      const frame = line.trimEnd()
      if (!result && frame.startsWith(nonce)) {
        try {
          result = openCodeWslTextTaskResult.parse(JSON.parse(frame.slice(nonce.length)))
        } catch {
          // A malformed frame is no result; the exit below reports the failure.
        }
      }
    })
  })
  child.stderr?.on('data', () => {})
  child.once('error', () => {})
  child.stdin?.on('error', () => {})
  // Ending stdin is the guest's cancel; it then stops its server before exiting.
  const cancel = (): void => {
    child.stdin?.end()
  }
  signal.addEventListener('abort', cancel, { once: true })
  try {
    child.stdin?.write(
      `${JSON.stringify({
        nonce,
        binary: input.binary,
        prefixArgs,
        prompt: input.prompt,
        runArgs,
        legacyVariantFlag: input.legacyVariantFlag,
        operation: input.operation,
        commandEnv: input.commandEnv,
        timeoutMs: Math.max(1, input.timeoutMs - (Date.now() - startedAt))
      })}\n`
    )
    if (signal.aborted) {
      cancel()
    }
    // Wait for the guest's own exit; force-stop the launcher only past the guest's cleanup bound.
    const bound = startedAt + input.timeoutMs + OPENCODE_WSL_TEXT_TASK_CLEANUP_MS - Date.now()
    const hung = new Promise<void>((resolve) =>
      start?.signal.addEventListener('abort', () => resolve(), { once: true })
    )
    await waitForProcessExitUntil(Promise.race([exited, hung]), Math.max(0, bound))
    if (child.exitCode === null && child.signalCode === null) {
      stopped = true
      await (deps.stop ?? killSourceControlAgentProcess)(child)
      await exited
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    child.stdin?.end()
  }
  return { result, code: stopped ? null : child.exitCode }
}
