import { createHash } from 'node:crypto'
import { createWindowsAppPathSnapshot } from '../pty/environment/windows-app-path'
import { stat } from 'node:fs/promises'
import { win32 as pathWin32 } from 'node:path'
import {
  windowsDiscovery,
  pendingShellConfiguration,
  shellSelectionGeneration
} from '../worker-thread-child-process/windows-discovery'
import { isDefinitiveAbsence } from '#shared/errors/definitive-filesystem-absence'
import { resolveWindowsShellStartupFamily } from '#shared/shell/launch/windows-terminal-shell'
import {
  PROBE_MARKER_ENV_VAR,
  resolveProfileLoadingFallbackShell,
  resolveProfileLoadingShell,
  withLaunchPath
} from './hydrate-shell-path'
import { SHELL_BOOKKEEPING_VARIABLES } from './shell-bookkeeping-variables'
import { shellProbeDetached } from './shell-path-probe'
import {
  keepOrcaPathEntries,
  bindShellProbeLifetime,
  spawnShellProbe,
  type ShellProbeHandOver
} from './shell-probe-lifetime'

const START_MARKER = '__ORCA_LOGIN_SHELL_ENV_START__'
const END_MARKER = '__ORCA_LOGIN_SHELL_ENV_END__'

const SPAWN_TIMEOUT_MS = 5000

type HandOverShellLeftovers = (
  ...args: [...Parameters<ShellProbeHandOver>, remainingMs: number]
) => boolean

type ShellReadOptions = {
  timeoutMs?: number
  handOverLeftovers?: HandOverShellLeftovers
  nonInteractiveArgs?: string[]
}

export type LoginShellEnvironmentCapture = {
  status: 'captured' | 'fallback'
  env: NodeJS.ProcessEnv
  /** On a cached read that came before any result: the first capture, still running. */
  firstRun?: Promise<LoginShellEnvironmentCapture>
}

type CachedEnvironment = {
  /** The last good result: a process-env fallback stays only until a capture replaces it. */
  last?: LoginShellEnvironmentCapture
  /** 0 process env, 1 fallback-shell capture, 2 primary-shell capture; a lower rank never replaces a higher one. */
  lastRank: 0 | 1 | 2
  /** When the newest finished run started; an older run finishing later is ignored. */
  attemptedAt: number
  unavailable?: boolean
  timeoutUntil?: number
  running?: { capture: Promise<LoginShellEnvironmentCapture>; startedAt: number }
}

const environmentCache = new Map<string, CachedEnvironment>()
const MAX_CACHED_ENVIRONMENTS = 8
/** Moves whenever a cached environment changes or is dropped. */
let cacheRevision = 0

/** Lets a reader of the cached capture tell, synchronously, that what it read is still current. */
export function loginShellEnvironmentRevision(): number {
  return cacheRevision
}

// fnm creates a folder per shell that can also appear in PATH copies saved by other tools.
function comparableShellValue(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const folder = env.FNM_MULTISHELL_PATH
  return folder ? env[key]?.replaceAll(folder, '\0') : env[key]
}

function sameShellEnvironment(previous: NodeJS.ProcessEnv, next: NodeJS.ProcessEnv): boolean {
  const unchanged = (key: string) =>
    SHELL_BOOKKEEPING_VARIABLES.has(key) ||
    comparableShellValue(previous, key) === comparableShellValue(next, key)
  return Object.keys(previous).every(unchanged) && Object.keys(next).every(unchanged)
}

function cachedEnvironment(key: string): CachedEnvironment {
  const existing = environmentCache.get(key)
  if (existing) {
    return existing
  }
  while (environmentCache.size >= MAX_CACHED_ENVIRONMENTS) {
    const oldest = environmentCache.keys().next().value
    if (oldest === undefined) {
      break
    }
    environmentCache.delete(oldest)
    cacheRevision++
  }
  const entry: CachedEnvironment = { attemptedAt: -Infinity, lastRank: 0 }
  environmentCache.set(key, entry)
  return entry
}

function processEnvironment(env?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return createWindowsAppPathSnapshot(env ?? process.env, env ? {} : process.env)
}

const POWERSHELL_ENVIRONMENT_DUMP =
  `$values = @{}; [Environment]::GetEnvironmentVariables().GetEnumerator() | ` +
  `ForEach-Object { $values[[string]$_.Key] = [string]$_.Value }; ` +
  `[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); ` +
  `[Console]::Write('${START_MARKER}'); ` +
  `[Console]::Write(($values | ConvertTo-Json -Compress)); ` +
  `[Console]::Write('${END_MARKER}')`

function shellProbe(shell: string): string[] | null {
  if (process.platform !== 'win32') {
    const command = `printf '\\0${START_MARKER}\\0'; /usr/bin/env -0; printf '\\0${END_MARKER}\\0'`
    return ['-ilc', command]
  }
  if (resolveWindowsShellStartupFamily(shell) === 'posix') {
    // Git Bash's own env holds MSYS paths (/c/..., TEMP=/tmp); a native child sees the converted values native agents get.
    const encoded = Buffer.from(POWERSHELL_ENVIRONMENT_DUMP, 'utf16le').toString('base64')
    return ['-ilc', `powershell.exe -NoLogo -NoProfile -NonInteractive -EncodedCommand ${encoded}`]
  }
  const basename = pathWin32.basename(shell).toLowerCase()
  if (basename !== 'powershell.exe' && basename !== 'pwsh.exe') {
    return null
  }
  return ['-NoLogo', '-Command', POWERSHELL_ENVIRONMENT_DUMP]
}

function parsePosixEnvironment(output: Buffer): NodeJS.ProcessEnv | null {
  const start = output.indexOf(Buffer.from(`\0${START_MARKER}\0`))
  const end = output.indexOf(Buffer.from(`\0${END_MARKER}\0`), start + START_MARKER.length + 2)
  if (start === -1 || end === -1) {
    return null
  }
  const bodyStart = start + START_MARKER.length + 2
  const entries = output.subarray(bodyStart, end).toString('utf8').split('\0')
  const environment: NodeJS.ProcessEnv = {}
  for (const entry of entries) {
    const separator = entry.indexOf('=')
    if (separator > 0) {
      environment[entry.slice(0, separator)] = entry.slice(separator + 1)
    }
  }
  return Object.keys(environment).length > 0 ? environment : null
}

function parsePowerShellEnvironment(output: Buffer): NodeJS.ProcessEnv | null {
  const text = output.toString('utf8')
  const start = text.indexOf(START_MARKER)
  const end = text.indexOf(END_MARKER, start + START_MARKER.length)
  if (start === -1 || end === -1) {
    return null
  }
  try {
    const parsed = JSON.parse(text.slice(start + START_MARKER.length, end)) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null
    }
    const entries = Object.entries(parsed).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string'
    )
    return entries.length > 0 ? Object.fromEntries(entries) : null
  } catch {
    return null
  }
}

function spawnShellAndReadEnvironment(
  shell: string,
  env: NodeJS.ProcessEnv,
  onTimeout: () => void,
  { timeoutMs = SPAWN_TIMEOUT_MS, handOverLeftovers, nonInteractiveArgs }: ShellReadOptions
): Promise<NodeJS.ProcessEnv | null> {
  const args = nonInteractiveArgs ?? shellProbe(shell)
  if (!args) {
    return Promise.resolve(null)
  }
  return new Promise((resolve, reject) => {
    let output = Buffer.alloc(0)
    let settled = false
    const limitAt = performance.now() + timeoutMs
    const hadProbeMarker = env[PROBE_MARKER_ENV_VAR] !== undefined
    // The marker asks interactive files to skip work; a profile that also obeys it could skip a value.
    const childEnv =
      hadProbeMarker || nonInteractiveArgs ? env : { ...env, [PROBE_MARKER_ENV_VAR]: '1' }
    const child = spawnShellProbe(shell, args, childEnv, shellProbeDetached())
    const lifetime = bindShellProbeLifetime(child)
    const settle = (value: NodeJS.ProcessEnv | null): void => {
      settled = true
      if (value && !hadProbeMarker) {
        delete value[PROBE_MARKER_ENV_VAR]
      }
      resolve(value)
    }
    const finish = (value: NodeJS.ProcessEnv | null): void => {
      clearTimeout(timer)
      lifetime.release()
      if (!settled) {
        settle(value)
      }
    }
    const timer = setTimeout(() => {
      if (settled) {
        lifetime.kill()
        lifetime.release()
        return
      }
      if (windowsDiscovery && !child.pid) {
        reject(new Error('Shell launch expired'))
      } else {
        onTimeout()
      }
      lifetime.kill()
      finish(null)
    }, timeoutMs)
    child.stdout?.on('error', () => finish(null))
    child.stdout?.on('data', (chunk: Buffer) => {
      // Read on once settled: closing the pipe would end programs that write to it.
      if (settled) {
        return
      }
      output = Buffer.concat([output, chunk])
      const parsed = process.platform === 'win32' ? null : parsePosixEnvironment(output)
      if (parsed) {
        // Programs the rc started can hold the pipe; the time limit still ends those left by then.
        settle(parsed)
        timer.unref()
        lifetime.unref(
          handOverLeftovers &&
            ((shell, group) => handOverLeftovers(shell, group, limitAt - performance.now()))
        )
      }
    })
    child.on('error', (error) => {
      if (windowsDiscovery?.abandoned(error)) {
        reject(error)
      }
      finish(null)
    })
    child.on('close', () => {
      finish(
        process.platform === 'win32'
          ? parsePowerShellEnvironment(output)
          : parsePosixEnvironment(output)
      )
    })
  })
}

/**
 * Reads variables without the interactive files or waiting for programs the profile left running.
 * POSIX only; null when the shell never answered.
 */
export async function readNonInteractiveShellVariables(
  shell: string,
  names: readonly string[],
  options: { mode: '-c' | '-lc'; timeoutMs: number }
): Promise<NodeJS.ProcessEnv | null> {
  const values = names.map((name) => `printf "${name}="; printenv ${name}; printf "\\0"`).join('; ')
  // One command for /bin/sh: shells such as nu stop their own line when printenv finds nothing.
  const command = `/bin/sh -c 'printf "\\0${START_MARKER}\\0"; ${values}; printf "\\0${END_MARKER}\\0"'`
  try {
    return await spawnShellAndReadEnvironment(shell, process.env, () => {}, {
      timeoutMs: options.timeoutMs,
      nonInteractiveArgs: [options.mode, command]
    })
  } catch {
    return null
  }
}

/** Conda's Git Bash activation can export a CA file that does not exist, which fails an agent's TLS (#84949). */
async function dropMissingWindowsCertFile(env: NodeJS.ProcessEnv): Promise<void> {
  const key = Object.keys(env).find((name) => name.toUpperCase() === 'SSL_CERT_FILE')
  const certFile = key && env[key]
  // Drive-letter paths only: a UNC stat can hang on a dead share.
  if (!certFile || !/^[a-z]:[\\/]/i.test(certFile)) {
    return
  }
  try {
    await stat(certFile)
  } catch (error) {
    if (isDefinitiveAbsence(error)) {
      delete env[key]
    }
  }
}

export type ResolveLoginShellEnvironmentOptions = {
  /** Reads the last capture or process fallback without starting or awaiting shell work. */
  cachedOnly?: boolean
  /** Only a run that started at or after this time answers, running or finished; one is started if none has. */
  startedAfter?: number
  /** Serves the last result, rerunning the shell in the background once the last run is older. */
  refreshAfterMs?: number
  /** A captured env is kept for good; only a fallback is rerun after `refreshAfterMs`. */
  keepCaptured?: boolean
  shellOverride?: string | null
  env?: NodeJS.ProcessEnv
  /** Per-shell probe budget; defaults to 5 s. */
  timeoutMs?: number
  /** For a process that exits right after the answer: takes programs the profile left on the pipes. */
  handOverLeftovers?: HandOverShellLeftovers
  spawner?: (shell: string, env: NodeJS.ProcessEnv) => Promise<NodeJS.ProcessEnv | null>
}

/** Capture terminal-shell environment or process fallback; cache by shell/environment and let newest-started completed runs win. */
const fallbackLoginShellEnvs = new WeakSet<NodeJS.ProcessEnv>()

/** Whether `env` came from a failed or unavailable login-shell capture. */
export function isFallbackLoginShellEnvironment(env: NodeJS.ProcessEnv): boolean {
  return fallbackLoginShellEnvs.has(env)
}

/** Preserve fallback capture status when an env snapshot is cloned or overlaid. */
export function inheritLoginShellCaptureStatus(
  source: NodeJS.ProcessEnv,
  target: NodeJS.ProcessEnv
): void {
  if (fallbackLoginShellEnvs.has(source)) {
    fallbackLoginShellEnvs.add(target)
  }
}

export function captureLoginShellEnvironment(
  options: ResolveLoginShellEnvironmentOptions = {}
): Promise<LoginShellEnvironmentCapture> {
  const configured = options.shellOverride === undefined && !options.spawner
  const configuring = configured && !options.cachedOnly && pendingShellConfiguration()
  if (configuring) {
    return configuring.then<LoginShellEnvironmentCapture>((ok) => {
      if (ok) {
        return captureLoginShellEnvironment(options)
      }
      const fallbackEnv = processEnvironment(options.env)
      fallbackLoginShellEnvs.add(fallbackEnv)
      return { status: 'fallback', env: fallbackEnv }
    })
  }
  const shell =
    options.shellOverride !== undefined ? options.shellOverride : resolveProfileLoadingShell()
  const fallback = options.shellOverride === undefined ? resolveProfileLoadingFallbackShell() : null
  const env = processEnvironment(options.env)
  fallbackLoginShellEnvs.add(env)
  const fellBack: LoginShellEnvironmentCapture = { status: 'fallback', env }
  // process.env PATH already holds the profile's entries (hydrateShellPath); rerunning rc files on it doubles them.
  const fromLaunchPath = options.env === undefined && process.platform !== 'win32'
  if (!shell) {
    return Promise.resolve(fellBack)
  }
  const envKey =
    options.env === undefined
      ? ''
      : createHash('sha256')
          .update(JSON.stringify(Object.entries(env).sort(([a], [b]) => a.localeCompare(b))))
          .digest('hex')
  const entry = cachedEnvironment(`${shell}\0${fallback ?? ''}\0${envKey}`)
  const run = (): Promise<LoginShellEnvironmentCapture> => {
    const generation = shellSelectionGeneration
    const changed = (): boolean => configured && generation !== shellSelectionGeneration
    const startedAt = Date.now()
    const probeEnv = fromLaunchPath ? withLaunchPath(env) : env
    let timedOut = false
    const onTimeout = (): void => {
      timedOut = true
    }
    const spawner =
      options.spawner ??
      ((probeShell: string, probeEnv: NodeJS.ProcessEnv) =>
        spawnShellAndReadEnvironment(probeShell, probeEnv, onTimeout, options))
    let fromFallbackShell = false
    let unavailable = false
    const probe = spawner(shell, probeEnv)
      .then(async (environment): Promise<LoginShellEnvironmentCapture> => {
        const captured = environment ?? (fallback ? await spawner(fallback, probeEnv) : null)
        if (!captured) {
          return fellBack
        }
        if (process.platform === 'win32') {
          await dropMissingWindowsCertFile(captured)
        }
        fromFallbackShell = !environment
        return {
          status: 'captured',
          env: fromLaunchPath ? keepOrcaPathEntries(captured, env) : captured
        }
      })
      .catch(() => {
        unavailable = !!windowsDiscovery && !options.spawner
        return fellBack
      })
    const capture = probe.then((result) => {
      if (!changed()) {
        return result
      }
      if (entry.running?.capture === capture) {
        entry.running = undefined
      }
      return captureLoginShellEnvironment(options)
    })
    entry.running = { capture, startedAt }
    void capture.then((result) => {
      if (entry.running?.capture === capture) {
        entry.running = undefined
        entry.unavailable = unavailable
      }
      if (unavailable || changed() || startedAt < entry.attemptedAt) {
        return
      }
      entry.attemptedAt = startedAt
      entry.timeoutUntil =
        windowsDiscovery && timedOut && result.status === 'fallback'
          ? startedAt + 60_000
          : undefined
      const rank = result.status !== 'captured' ? 0 : fromFallbackShell ? 1 : 2
      if (rank >= entry.lastRank) {
        if (!entry.last || !sameShellEnvironment(entry.last.env, result.env)) {
          cacheRevision++
        }
        entry.last = result
        entry.lastRank = rank
      }
    })
    return capture
  }
  const { running, last } = entry
  if (options.cachedOnly) {
    // A failed Windows spawn finished the first attempt. Leave the next live read free to retry.
    if (!running && !last && entry.unavailable) {
      return Promise.resolve(fellBack)
    }
    return Promise.resolve(last ?? { ...fellBack, firstRun: running?.capture })
  }
  if (options.startedAfter !== undefined) {
    if (running && running.startedAt >= options.startedAfter) {
      return running.capture
    }
    // Strictly later: a same-millisecond run may predate the request.
    return last && entry.attemptedAt > options.startedAfter ? Promise.resolve(last) : run()
  }
  if (!last) {
    return running?.capture ?? run()
  }
  const stale =
    options.refreshAfterMs !== undefined &&
    Date.now() >= (entry.timeoutUntil ?? 0) &&
    Date.now() - entry.attemptedAt >= options.refreshAfterMs &&
    !(options.keepCaptured && last.status === 'captured')
  if (stale && !running) {
    void run()
  }
  return Promise.resolve(last)
}

export function resolveLoginShellEnvironment(
  options: ResolveLoginShellEnvironmentOptions = {}
): Promise<NodeJS.ProcessEnv> {
  return captureLoginShellEnvironment(options).then((capture) => capture.env)
}
