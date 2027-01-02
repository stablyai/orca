import { collectExplicitEnvKeys } from '../storage-admission'
import { resolveProviderChildEnv, type ProviderProcessLaunch } from './provider-process-launch'
import { PROVIDER_SPAWN_FAILURE_MARKER } from './provider-spawn-failure-report'
import { isBunAotExecutable, isBunStandaloneRuntime } from '#shared/runtime/bun-compiled-executable'
import { nodeModeEnv } from '#shared/runtime/install-sibling-require'
import { PROVIDER_SUPERVISOR_ENTRY } from '#shared/runtime/orcad-internal-child'
import { resolveProviderExecPath } from './provider-exec-path'

/** Time the provider gets to exit on its own after its stdin ends, before SIGTERM. */
export const PROVIDER_STDIN_END_GRACE_MS = 1_000
/** Time the provider group gets to flush and exit after SIGTERM, before SIGKILL. */
export const PROVIDER_SIGTERM_GRACE_MS = 3_000
/** A stop the user waits on (context clear) asks the supervisor to reap its group after this;
 * Claude itself usually exits within it, so only a straggler in its group gets killed. */
export const PROVIDER_BRIEF_SIGTERM_GRACE_MS = 1_000
/** Asks a stopping supervisor to reap its group now; a repeated SIGTERM stays a plain stop. */
export const PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL = 'SIGUSR2'
/** Bound kernel kill completion; a process stuck on a hung drive must not hang close/recovery forever. */
export const PROVIDER_GROUP_REAP_TIMEOUT_MS = 1_500
/** Longest a supervisor waits, after its provider exits, to relay output still in the pipes. */
export const PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS = 1_000
/** Wrapper stop budget; killing it before both graces and reap finish can orphan the group. */
export const PROVIDER_SUPERVISOR_MAX_STOP_MS =
  PROVIDER_STDIN_END_GRACE_MS +
  PROVIDER_SIGTERM_GRACE_MS +
  PROVIDER_GROUP_REAP_TIMEOUT_MS +
  PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS

/** Inline supervisor source kept dependency-free for the spawned Node child. */
export const POSIX_PROVIDER_SUPERVISOR_SCRIPT = `
const { spawn } = require('node:child_process')
const spec = JSON.parse(Buffer.from(process.env.ORCA_PROVIDER_SUPERVISOR_SPEC, 'base64').toString())
// The provider's own argv, after this script's '--'.
const [providerCommand, ...providerArgs] = process.argv.slice(1)
// A detached supervisor is reparented when its owner exits. The new parent may
// be PID 1 or a platform subreaper, so any other parent means no live owner.
const ownerGone = () => process.ppid !== spec.ownerPid
// Registered before the spawn, so a stop that lands while the provider starts still reaps it.
for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) process.on(signal, () => stopProviderGroup(signal))
process.on(${JSON.stringify(PROVIDER_SUPERVISOR_REAP_NOW_SIGNAL)}, () => {
  sigtermGraceCut = true
  stopProviderGroup('SIGTERM')
})
// Orca can die before this runs; spawning then would start a provider nothing watches.
if (ownerGone()) process.exit(1)
const childEnv = { ...process.env, ...spec.nodeEnv }
delete childEnv.ORCA_PROVIDER_SUPERVISOR_SPEC
if (spec.nodeEnv.ELECTRON_RUN_AS_NODE === undefined) delete childEnv.ELECTRON_RUN_AS_NODE
delete childEnv.BUN_BE_BUN
// The owner sees only this pid's exit; this marked last stderr line says the provider never started.
const exitWithSpawnFailure = (error, thrown) => {
  const report = { thrown, code: (error && error.code) || 'UNKNOWN', message: String(error && error.message) }
  try { require('node:fs').writeSync(2, ${JSON.stringify(PROVIDER_SPAWN_FAILURE_MARKER)} + JSON.stringify(report) + '\\n') } catch {}
  process.exit(127)
}
// Orca opens extra fds only for the supervisor; /dev/null shields those slots from the provider child.
const reports = typeof process.send === 'function'
const ownerFd = Number.isInteger(spec.ownerDeathFd) && spec.ownerDeathFd >= 3 ? spec.ownerDeathFd : null
const shield = reports || ownerFd !== null ? require('node:fs').openSync('/dev/null', 'r') : null
const extraStdio = shield === null ? [] : Array.from(
  { length: Math.max(reports ? 1 : 0, (ownerFd ?? 2) - 2) },
  (_, i) => ((i + 3 === 3 && reports) || i + 3 === ownerFd ? shield : 'ignore')
)
let child
try {
  child = spawn(providerCommand, providerArgs, { cwd: spec.cwd, env: childEnv, stdio: ['pipe', 'pipe', 'pipe', ...extraStdio], detached: true })
} catch (error) {
  exitWithSpawnFailure(error, true)
}
if (shield !== null) { try { require('node:fs').closeSync(shield) } catch {} }
if (reports) {
  const disconnect = () => { try { process.disconnect() } catch {} }
  try { if (child.pid) process.send({ pgid: child.pid }, disconnect); else disconnect() } catch { disconnect() }
}
let timer, ownerPipe, ownerShutdownTimer
let settling = false, sigtermGraceCut = false, providerExited = false
const closeOwnerWatch = () => {
  if (timer) { clearInterval(timer); timer = null }
  if (ownerPipe) { try { ownerPipe.destroy() } catch {} ownerPipe = null }
}
const providerGroupExists = () => {
  if (!child.pid) return false
  try { process.kill(-child.pid, 0); return true } catch (error) { return Boolean(error && error.code !== 'ESRCH') }
}
const waitForProviderGroupExit = async (timeoutMs, stopWaiting = () => false) => {
  const deadline = Date.now() + timeoutMs
  while (providerGroupExists()) {
    if (Date.now() >= deadline || stopWaiting()) return false
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  return true
}
const reapOwnedProviderGroup = async () => {
  if (!child.pid) return false
  try { process.kill(-child.pid, 'SIGKILL') } catch (error) { if (error && error.code !== 'ESRCH') return false }
  return waitForProviderGroupExit(${PROVIDER_GROUP_REAP_TIMEOUT_MS})
}
const finishWithProviderOutcome = (code, signal) => {
  if (!signal) return process.exit(code ?? 1)
  // Re-raise with the default action; this supervisor's own handler would swallow it.
  process.removeAllListeners(signal)
  process.kill(process.pid, signal)
}
// Every stop is the same: SIGTERM the group, SIGKILL it after its grace (or once asked to reap now), and exit
// only once it is gone. Whoever stops this pid judges the provider by it, so a dead supervisor means a dead group.
const stopProviderGroup = (receivedSignal) => {
  if (settling) return
  settling = true
  closeOwnerWatch()
  if (ownerShutdownTimer) clearTimeout(ownerShutdownTimer)
  try { process.kill(-child.pid, 'SIGTERM') } catch {}
  // A one-shot's helpers die with it once it has exited; a session's keep the grace to clean up.
  const graceOver = () => sigtermGraceCut || (spec.lifetime === 'one-shot' && providerExited)
  void waitForProviderGroupExit(spec.sigtermGraceMs, graceOver)
    .then((exited) => exited || reapOwnedProviderGroup())
    .then((reaped) => {
      if (!reaped) return process.exit(1)
      finishWithProviderOutcome(137, receivedSignal)
    })
}
const scheduleOwnerShutdown = () => {
  if (settling || ownerShutdownTimer) return
  // A normal close ends the provider's stdin first; allow it to flush and
  // exit before forcing the group, while still bounding an orphaned child.
  ownerShutdownTimer = setTimeout(() => stopProviderGroup(null), spec.stdinEndGraceMs)
  ownerShutdownTimer.unref()
}
// A one-shot's stdin end is the end of its request, not a stop; only its owner's death stops it.
if (spec.lifetime !== 'one-shot') {
  process.stdin.once('end', scheduleOwnerShutdown)
  process.stdin.once('close', scheduleOwnerShutdown)
}
// A spawn that failed outright (EMFILE, ENFILE) has no pid and no pipes; its 'error' reports it.
if (child.pid) {
  process.stdin.pipe(child.stdin)
  child.stdout.pipe(process.stdout)
  child.stderr.pipe(process.stderr)
  // A dead owner's stdout pipe raises EPIPE; unhandled, it would end this pid before the group.
  for (const stream of [process.stdin, process.stdout, process.stderr, child.stdin, child.stdout, child.stderr]) {
    stream.on('error', () => {})
  }
}
// Exit can land before the provider's last output is relayed; a one-shot's answer is that output.
const drainProviderOutput = () => {
  const ended = (stream) => stream.readableEnded || stream.destroyed ? null : new Promise((resolve) => {
    stream.once('end', resolve)
    stream.once('close', resolve)
  })
  const flushed = (stream) => new Promise((resolve) => stream.write('', resolve))
  const drained = Promise.all([child.stdout, child.stderr].map(ended))
    .then(() => Promise.all([process.stdout, process.stderr].map(flushed)))
  return Promise.race([drained, new Promise((resolve) => setTimeout(resolve, ${PROVIDER_OUTPUT_DRAIN_TIMEOUT_MS}))])
}
const reapProviderExit = async (code, signal) => {
  if (settling) return
  settling = true
  closeOwnerWatch()
  if (ownerShutdownTimer) clearTimeout(ownerShutdownTimer)
  if (!(await reapOwnedProviderGroup())) return process.exit(1)
  await drainProviderOutput()
  finishWithProviderOutcome(code, signal)
}
// An owner that is gone gets the close its owner would have asked for, made here on its behalf.
const onOwnerGone = () => {
  if (settling) return
  closeOwnerWatch()
  process.stdin.unpipe(child.stdin)
  try { child.stdin.end() } catch {}
  // A one-shot's stdin end was its request, so only a stop is left to ask for.
  if (spec.lifetime === 'one-shot' || spec.closeRequest !== 'stdin-end') return stopProviderGroup(null)
  scheduleOwnerShutdown()
}
if (ownerFd !== null) {
  try {
    ownerPipe = new (require('node:net').Socket)({ fd: ownerFd, readable: true, writable: false })
    ownerPipe.unref()
    for (const ev of ['end', 'close', 'error']) ownerPipe.once(ev, onOwnerGone)
    ownerPipe.resume()
    if (ownerGone()) onOwnerGone()
  } catch { ownerPipe = null }
}
if (!ownerPipe) { timer = setInterval(() => { if (ownerGone()) onOwnerGone() }, 100); timer.unref() }
child.once('error', (error) => {
  closeOwnerWatch()
  exitWithSpawnFailure(error, false)
})
child.once('exit', (code, signal) => {
  providerExited = true
  void reapProviderExit(code, signal)
})
`

/** Session stdin-end requests close; one-shot stdin-end only completes the request. */
export type ProviderSupervisorLifetime = 'session' | 'one-shot'

/** Owner death repeats this close request, including optional immediate SIGTERM. */
export type ProviderCloseRequest = 'stdin-end' | 'stdin-end-and-sigterm'

export type ProviderSupervisorOptions = {
  cwd?: string
  lifetime?: ProviderSupervisorLifetime
  /** Defaults to the immediate stop; a provider that drains on its stdin end opts into 'stdin-end'. */
  closeRequest?: ProviderCloseRequest
  /** The process the supervisor serves; it must be the supervisor's parent. */
  ownerPid?: number
  /** Pipe fd held open by the owner so owner death fires EOF without polling. */
  ownerDeathFd?: number
  /** The native owner's path, for a host that cannot resolve app resources itself. */
  ownerExecutable?: string
  /** Supervise with the inline script, for a host without the native owner, such as a WSL guest. */
  scriptOwner?: boolean
  stdinEndGraceMs?: number
  sigtermGraceMs?: number
}

// Keep user Node/Bun startup options on the provider, outside the supervisor bootstrap.
const PROVIDER_ONLY_NODE_ENV_KEYS = [
  'NODE_OPTIONS',
  'NODE_REPL_EXTERNAL_MODULE',
  'BUN_OPTIONS'
] as const

// A longer grace than the max stop allows would let recovery or close SIGKILL mid-stop.
function assertGraceWithin(name: string, graceMs: number, maxMs: number): void {
  if (!Number.isInteger(graceMs) || graceMs < 0 || graceMs > maxMs) {
    throw new RangeError(`Provider supervisor ${name} grace ${graceMs} ms is outside 0-${maxMs} ms`)
  }
}

// `never` makes an env-bearing launch a type error here: env is resolved before supervision.
type ProviderSupervisedCommand = Pick<ProviderProcessLaunch, 'command' | 'args' | 'cwd'> & {
  env?: never
  envToDelete?: never
}

export function supervisedPosixLaunch(
  launch: ProviderSupervisedCommand,
  childEnv: NodeJS.ProcessEnv,
  {
    cwd = launch.cwd ?? process.cwd(),
    ownerPid = process.pid,
    ownerDeathFd,
    lifetime = 'session',
    closeRequest = 'stdin-end-and-sigterm',
    stdinEndGraceMs = PROVIDER_STDIN_END_GRACE_MS,
    sigtermGraceMs = PROVIDER_SIGTERM_GRACE_MS
  }: ProviderSupervisorOptions = {}
): { command: string; args: string[]; env: NodeJS.ProcessEnv } {
  assertGraceWithin('stdin-end', stdinEndGraceMs, PROVIDER_STDIN_END_GRACE_MS)
  assertGraceWithin('SIGTERM', sigtermGraceMs, PROVIDER_SIGTERM_GRACE_MS)
  // Keep prompts in argv: Linux caps individual env strings at 128 KiB; Node startup options belong only in the spec.
  const strippedKeys = new Set<string>(PROVIDER_ONLY_NODE_ENV_KEYS)
  const supervisorEnv: NodeJS.ProcessEnv = {}
  const nodeEnv: Record<string, string> = {}
  for (const [key, value] of Object.entries(childEnv)) {
    if (strippedKeys.has(key)) {
      if (value !== undefined) {
        nodeEnv[key] = value
      }
    } else {
      supervisorEnv[key] = value
    }
  }
  // Preserve explicit ELECTRON_RUN_AS_NODE requested by providers (e.g. bundled Electron runtimes).
  if (childEnv.ELECTRON_RUN_AS_NODE !== undefined) {
    nodeEnv.ELECTRON_RUN_AS_NODE = childEnv.ELECTRON_RUN_AS_NODE
  }
  const supervisorSpec = Buffer.from(
    JSON.stringify({
      cwd,
      ownerPid,
      ownerDeathFd,
      lifetime,
      closeRequest,
      stdinEndGraceMs,
      sigtermGraceMs,
      nodeEnv
    })
  ).toString('base64')
  return {
    command: process.execPath,
    args: [
      ...(isBunAotExecutable()
        ? [PROVIDER_SUPERVISOR_ENTRY]
        : [
            ...(isBunStandaloneRuntime() ? ['--config=/dev/null', '--no-env-file'] : []),
            '-e',
            POSIX_PROVIDER_SUPERVISOR_SCRIPT
          ]),
      '--',
      launch.command,
      ...launch.args
    ],
    // Only the supervisor needs Node/Bun interpreter mode; the provider env above strips these markers.
    env: nodeModeEnv({
      ...supervisorEnv,
      ORCA_PROVIDER_SUPERVISOR_SPEC: supervisorSpec
    })
  }
}

export function createProviderSpawnSpec(
  launch: ProviderProcessLaunch,
  baseEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform,
  {
    lifetime = 'session',
    closeRequest = 'stdin-end-and-sigterm',
    stdinEndGraceMs = PROVIDER_STDIN_END_GRACE_MS,
    sigtermGraceMs = PROVIDER_SIGTERM_GRACE_MS,
    ownerExecutable,
    scriptOwner = false
  }: ProviderSupervisorOptions = {}
) {
  assertGraceWithin('stdin-end', stdinEndGraceMs, PROVIDER_STDIN_END_GRACE_MS)
  assertGraceWithin('SIGTERM', sigtermGraceMs, PROVIDER_SIGTERM_GRACE_MS)
  const supervised = platform !== 'win32'
  const env = resolveProviderChildEnv(launch, baseEnv)
  if (supervised && launch.env?.ELECTRON_RUN_AS_NODE === undefined) {
    delete env.ELECTRON_RUN_AS_NODE
  }
  const owner = (): string =>
    scriptOwner ? process.execPath : (ownerExecutable ?? resolveProviderExecPath(platform))
  const deletedKeySet =
    launch.envToDelete && launch.envToDelete.length > 0
      ? new Set(launch.envToDelete.map((key) => (platform === 'win32' ? key.toUpperCase() : key)))
      : null
  const explicitEnvKeys =
    launch.explicitEnvKeys !== undefined
      ? launch.explicitEnvKeys.filter(
          (key) => !deletedKeySet?.has(platform === 'win32' ? key.toUpperCase() : key)
        )
      : collectExplicitEnvKeys(launch.env, launch.envToDelete, platform)
  return {
    program: supervised ? owner() : launch.command,
    args: supervised
      ? [
          '--cli-input-fd7',
          String(stdinEndGraceMs),
          String(sigtermGraceMs),
          lifetime,
          closeRequest,
          '--',
          launch.command,
          ...launch.args
        ]
      : launch.args,
    command: launch.command,
    env,
    explicitEnvKeys: explicitEnvKeys as readonly string[],
    cwd: launch.cwd ?? process.cwd(),
    detached: supervised,
    supervised,
    scriptOwner,
    lifetime,
    closeRequest,
    stdinEndGraceMs,
    sigtermGraceMs
  }
}

export type ProviderSpawnSpec = Omit<
  ReturnType<typeof createProviderSpawnSpec>,
  'explicitEnvKeys'
> & {
  /** Keys explicitly supplied on `launch.env` (excludes ambient inherited host env). */
  explicitEnvKeys?: readonly string[]
}
