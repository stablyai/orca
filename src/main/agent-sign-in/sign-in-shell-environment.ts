import { runProcess, spawnProcess } from '@orca/process-host'
import { AGENT_SIGN_IN_ERRORS } from '../../shared/agent-session/lifecycle/launch/agent-sign-in-contract'
import {
  END_MARKER,
  keepOrcaPathEntries,
  parsePosixEnvironment,
  parsePowerShellEnvironment,
  peekLoginShellEnvironment,
  shellProbe,
  START_MARKER
} from '../startup/shell-environment/login-shell-environment'
import { withLaunchPath } from '../startup/shell-environment/hydrate-shell-path'
import { shellProbeDetached } from '../startup/shell-environment/shell-path-probe'
import { bindShellProbeLifetime } from '../startup/shell-environment/shell-probe-lifetime'
import {
  PERSISTED_WINDOWS_PATH_CACHE_TTL_MS,
  peekPersistedWindowsPathCache,
  WINDOWS_PATH_REGISTRY_KEYS
} from '../pty/environment/windows-environment-path'
import { mergeWindowsPathSegments } from '../pty/environment/windows-path-segment-merge'
import { expandWindowsEnvironmentVariables } from '../../shared/shell/launch/windows-environment-expansion'
import { getRegExePath } from '../windows/windows-command-paths'

/** The probe's framed body, in UTF-8 bytes before decoding (markers excluded). POSIX bodies are
 *  the NUL-separated env `/usr/bin/env -0` prints, which already passed exec: macOS caps argv+env
 *  at ARG_MAX (1 MiB), Linux at 3/4 of the 8 MiB stack ceiling. Windows has no aggregate env
 *  limit, so its JSON body takes Orca's process-output cap and a larger env is refused. */
export function signInShellBodyLimit(platform: NodeJS.Platform): number {
  return platform === 'darwin' ? 1_048_576 : platform === 'linux' ? 6_291_456 : 8_388_608
}

const REGISTRY_OUTPUT_LIMIT_BYTES = 8 * 1024 * 1024
const EXPANDED_PATH_LIMIT_BYTES = 8 * 1024 * 1024

/** Sign-in's preparation budget and owner: the deadline, the click's cancel and settlement accounting. */
export type SignInPreparation = {
  signal: AbortSignal
  /** Monotonic (performance.now()) deadline for the whole preparation. */
  deadline: number
  /** Physical work that outlives a refused attempt holds the preparation slot until it settles. */
  track: (settled: Promise<void>) => void
}

export function signInEnvironmentError(): Error {
  return new Error(AGENT_SIGN_IN_ERRORS.shellEnvironment)
}

function remainingMs(operation: SignInPreparation): number {
  operation.signal.throwIfAborted()
  const remaining = operation.deadline - performance.now()
  if (remaining <= 0) {
    throw signInEnvironmentError()
  }
  return remaining
}

/** Retains only the framed body; noise before and after it is drained, never kept. */
class FramedBody {
  private carry = Buffer.alloc(0)
  private readonly chunks: Buffer[] = []
  private bytes = 0
  state: 'before' | 'body' | 'done' | 'overflow' = 'before'

  constructor(
    private readonly start: Buffer,
    private readonly end: Buffer,
    private readonly limit: number
  ) {}

  push(chunk: Buffer): void {
    if (this.state === 'done' || this.state === 'overflow') {
      return
    }
    const data = this.carry.length > 0 ? Buffer.concat([this.carry, chunk]) : chunk
    if (this.state === 'before') {
      const at = data.indexOf(this.start)
      if (at === -1) {
        this.carry = data.subarray(Math.max(0, data.length - (this.start.length - 1)))
        return
      }
      this.state = 'body'
      this.carry = Buffer.alloc(0)
      this.pushBody(data.subarray(at + this.start.length))
      return
    }
    this.carry = Buffer.alloc(0)
    this.pushBody(data)
  }

  private pushBody(data: Buffer): void {
    const at = data.indexOf(this.end)
    const body = at === -1 ? data.subarray(0, Math.max(0, data.length - (this.end.length - 1))) : data.subarray(0, at)
    this.bytes += body.length
    if (this.bytes > this.limit) {
      this.state = 'overflow'
      this.chunks.length = 0
      return
    }
    this.chunks.push(Buffer.from(body))
    if (at === -1) {
      // The tail may hold the start of the end marker; it is counted once the next chunk decides.
      this.carry = Buffer.from(data.subarray(body.length))
      return
    }
    this.state = 'done'
  }

  /** The body re-framed as the shared parser reads it. */
  framed(): Buffer | null {
    return this.state === 'done' ? Buffer.concat([this.start, ...this.chunks, this.end]) : null
  }
}

type ProbeOutcome = { kind: 'env'; env: NodeJS.ProcessEnv } | { kind: 'none' }

function markers(): { start: Buffer; end: Buffer } {
  return process.platform === 'win32'
    ? { start: Buffer.from(START_MARKER), end: Buffer.from(END_MARKER) }
    : { start: Buffer.from(`\0${START_MARKER}\0`), end: Buffer.from(`\0${END_MARKER}\0`) }
}

/** One private run of chat's probe: same shell, args and parser, never shared or cached. A bound or
 *  deadline that ends it is sign-in's own failure, so it refuses rather than falling back. */
function probeShellOnce(
  shell: string,
  env: NodeJS.ProcessEnv,
  operation: SignInPreparation
): Promise<ProbeOutcome> {
  const args = shellProbe(shell)
  if (!args) {
    return Promise.resolve({ kind: 'none' })
  }
  const timeoutMs = remainingMs(operation)
  const { start, end } = markers()
  const body = new FramedBody(start, end, signInShellBodyLimit(process.platform))
  const child = spawnProcess({ program: shell, args, env, detached: shellProbeDetached() })
  const lifetime = bindShellProbeLifetime(child)
  const settled = Promise.withResolvers<void>()
  // Credit returns only when the root and its pipes close; a kill request alone proves nothing.
  operation.track(settled.promise)
  return new Promise<ProbeOutcome>((resolve, reject) => {
    let finished = false
    const finish = (outcome: ProbeOutcome | Error): void => {
      if (finished) {
        return
      }
      finished = true
      clearTimeout(timer)
      operation.signal.removeEventListener('abort', onAbort)
      if (outcome instanceof Error) {
        lifetime.kill()
        reject(outcome)
      } else {
        resolve(outcome)
      }
    }
    const onAbort = (): void => finish(new Error('agent_sign_in_cancelled'))
    const timer = setTimeout(() => finish(signInEnvironmentError()), timeoutMs)
    operation.signal.addEventListener('abort', onAbort, { once: true })
    child.stdin.on('error', () => {})
    child.stdout.on('error', () => {})
    child.stderr.on('error', () => {})
    child.stdin.end()
    child.stderr.resume()
    child.stdout.on('data', (chunk: Buffer) => {
      body.push(chunk)
      if (body.state === 'overflow') {
        finish(signInEnvironmentError())
      }
    })
    child.on('error', () => {
      settled.resolve()
      lifetime.release()
      finish({ kind: 'none' })
    })
    child.on('close', () => {
      settled.resolve()
      lifetime.release()
      const framed = body.framed()
      const parsed = framed
        ? process.platform === 'win32'
          ? parsePowerShellEnvironment(framed)
          : parsePosixEnvironment(framed)
        : null
      finish(parsed ? { kind: 'env', env: parsed } : { kind: 'none' })
    })
  })
}

/** Chat's capture order (shell, fallback shell, then the process env), run privately. */
async function captureShellEnvironmentPrivately(
  peek: ReturnType<typeof peekLoginShellEnvironment> & { shell: string },
  operation: SignInPreparation
): Promise<NodeJS.ProcessEnv> {
  const probeEnv = peek.fromLaunchPath ? withLaunchPath(peek.env) : peek.env
  let outcome = await probeShellOnce(peek.shell, probeEnv, operation)
  if (outcome.kind === 'none' && peek.fallback) {
    outcome = await probeShellOnce(peek.fallback, probeEnv, operation)
  }
  if (outcome.kind === 'none') {
    return peek.env
  }
  return peek.fromLaunchPath ? keepOrcaPathEntries(outcome.env, peek.env) : outcome.env
}

/** Upper bound of a `%VAR%` expansion, counted before building it. */
function expandedLengthWithin(
  value: string,
  env: Readonly<Record<string, string | undefined>>,
  limit: number
): boolean {
  const lowerKeys = new Map(Object.keys(env).map((key) => [key.toLowerCase(), key]))
  let length = value.length
  for (const match of value.matchAll(/%([^%]+)%/g)) {
    const name = match[1] ?? ''
    const key = env[name] !== undefined ? name : lowerKeys.get(name.toLowerCase())
    const replacement = key ? env[key] : undefined
    if (typeof replacement === 'string') {
      length += replacement.length - match[0].length
    }
    // UTF-16 units bound UTF-8 bytes within a factor of three.
    if (length * 3 > limit) {
      return false
    }
  }
  return true
}

/** One hive through reg.exe, the way the native reader qualifies it: a string Path, or none. */
async function queryRegistryPath(
  key: string,
  valueName: string,
  operation: SignInPreparation
): Promise<{ failed: true } | { failed: false; segments: string[] }> {
  const timeoutMs = remainingMs(operation)
  const settled = Promise.withResolvers<void>()
  operation.track(settled.promise)
  const result = await runProcess({
    program: getRegExePath(process.env),
    args: ['query', key],
    timeoutMs,
    signal: operation.signal,
    maxOutputBytes: REGISTRY_OUTPUT_LIMIT_BYTES,
    onChildTerminated: () => settled.resolve()
  }).catch(() => null)
  operation.signal.throwIfAborted()
  if (result === null) {
    settled.resolve()
    return { failed: true }
  }
  // A cut-short or out-of-time read could hide part of PATH: sign-in's own failure, never a fallback.
  if (result.timedOut || result.outputTruncated) {
    throw signInEnvironmentError()
  }
  if (result.code !== 0) {
    return { failed: true }
  }
  const pattern = new RegExp(`^\\s*${valueName}\\s+(REG_\\w+)\\s+(.*)$`, 'i')
  const line = result.stdout
    .split(/\r?\n/)
    .map((entry) => pattern.exec(entry))
    .find((match) => match !== null)
  if (!line) {
    return { failed: false, segments: [] }
  }
  const type = line[1]?.toUpperCase()
  if (type !== 'REG_SZ' && type !== 'REG_EXPAND_SZ') {
    throw signInEnvironmentError()
  }
  const value = line[2]?.trim() ?? ''
  if (!expandedLengthWithin(value, process.env, EXPANDED_PATH_LIMIT_BYTES)) {
    throw signInEnvironmentError()
  }
  return {
    failed: false,
    segments: expandWindowsEnvironmentVariables(value, process.env)
      .split(';')
      .map((segment) => segment.trim())
      .filter(Boolean)
  }
}

/** The saved Windows PATH a chat launch merges: a fresh committed read, else one private batch. */
async function signInPersistedWindowsPath(
  operation: SignInPreparation,
  forceFresh: boolean
): Promise<string[]> {
  const peek = peekPersistedWindowsPathCache()
  if (
    !forceFresh &&
    peek.readAt !== null &&
    Date.now() - peek.readAt < PERSISTED_WINDOWS_PATH_CACHE_TTL_MS
  ) {
    return peek.segments
  }
  const resolved: string[][] = []
  // HKLM then HKCU, one at a time, as the merge orders them.
  for (const [index, [key, valueName]] of WINDOWS_PATH_REGISTRY_KEYS.entries()) {
    const read = await queryRegistryPath(key, valueName, operation)
    const segments = read.failed ? peek.lastGoodByHive[index] : read.segments
    if (!segments) {
      // A hive with no good read ever leaves PATH as captured, as chat's reader does.
      return []
    }
    resolved.push(segments)
  }
  return resolved.flat()
}

/** The shell env a chat launch would read now (cache peek first, never joining, sharing or
 *  publishing a run), with Windows' saved PATH merged as chat merges it. `afterMiss` is chat's
 *  refresh after a missing program: a run started after `askedAt`, or the saved PATH reread. */
export async function signInHostShellEnvironment(
  operation: SignInPreparation,
  afterMiss?: { askedAt: number },
  /** One click's private capture, reused where chat would reuse its result (Windows' miss). */
  click: { captured?: NodeJS.ProcessEnv } = {}
): Promise<NodeJS.ProcessEnv> {
  const peek = peekLoginShellEnvironment()
  const windows = process.platform === 'win32'
  const refreshShell = afterMiss !== undefined && !windows
  let env: NodeJS.ProcessEnv
  if (!peek.shell) {
    env = peek.env
  } else if (peek.last && (!refreshShell || peek.lastStartedAt > (afterMiss?.askedAt ?? Infinity))) {
    // Chat serves the prior map while a stale one refreshes; sign-in uses it and skips that refresh.
    env = peek.last.env
  } else if (click.captured && !refreshShell) {
    env = click.captured
  } else {
    env = await captureShellEnvironmentPrivately({ ...peek, shell: peek.shell }, operation)
    click.captured = env
  }
  if (!windows) {
    return env
  }
  const merged = { ...env }
  mergeWindowsPathSegments(
    merged,
    await signInPersistedWindowsPath(operation, afterMiss !== undefined),
    process.platform,
    process.env
  )
  return merged
}
