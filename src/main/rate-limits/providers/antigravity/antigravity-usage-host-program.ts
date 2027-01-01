import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { noteStockAgyVersion } from '../../../antigravity/accounts/agy-account-selection'
import { savedAgyMinimum } from '../../../antigravity/antigravity-cli-version'
import { chooseManagedAgentCli } from '../../../managed-agent-cli/managed-agent-cli-choice'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { abortSignalWithTimeout } from '../../../lib/abort-signal-with-timeout'
import { hasReachedAppVersion } from '#shared/app-lifecycle/identity/app-version'
import { overlayEnvironmentVariables } from '#shared/shell/launch/environment-overlay'
import { windowsLocalAppDataBinDirectories } from '../../../acp/launch/acp-windows-install-directories'
import { resolveCommandOnLocalPath } from '../../../command-path/command-path-resolver'
import {
  resolveHiddenProbeCwdAsync,
  withHiddenProbeCwdRecovery
} from '../../../lib/hidden-probe-cwd'
import {
  DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS,
  resolveConfiguredOrSystemProxyEnv
} from '../../../network/system-proxy-child-env'
import { shouldRetrySystemProxyConnectionFailure } from '../../../network/system-proxy-pac-rules'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import {
  inheritWindowsDiscoveryPath,
  readWindowsDiscoveryPath
} from '../../../pty/environment/windows-app-path'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION,
  ANTIGRAVITY_MIN_USAGE_VERSION,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
  ANTIGRAVITY_USAGE_PROXY_PROBE_URLS,
  ANTIGRAVITY_VERSION_ARGS,
  ANTIGRAVITY_VERSION_TIMEOUT_MS,
  parseAntigravityVersionOutput
} from './antigravity-usage-command'
import {
  ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON,
  ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON,
  stderrShowsInteractiveSignIn
} from './antigravity-usage-error'
import { parseAntigravityUsageStdout, stdoutShowsModelTurn } from './antigravity-usage-response'
import { runWindowsAntigravityProbe } from './antigravity-usage-windows'
import {
  resolveAntigravityAgentProxyEnv,
  type AntigravityUsageProxySettings
} from './antigravity-usage-proxy-env'

const MAX_CACHED_HOST_VERSIONS = 16
// Warm agy /usage reads take ~2.1–2.6s; skip failover spawns that cannot finish before the deadline.
const MIN_PROXY_FAILOVER_REMAINING_MS = 3_000

// Keyed by runner so production `runProcess` shares one bounded cache while test mocks stay isolated.
const verifiedHostVersionsByRunner = new WeakMap<typeof runProcess, Map<string, string>>()

const versionCacheKey = (runCommand: typeof runProcess): typeof runProcess =>
  runCommand === runWindowsAntigravityProbe ? runProcess : runCommand

const readEnvCaseInsensitive = (env: NodeJS.ProcessEnv, key: string): string | undefined =>
  env[key] ?? Object.entries(env).find(([k]) => k.toUpperCase() === key.toUpperCase())?.[1]

const definedEnv = (env: NodeJS.ProcessEnv): Record<string, string> =>
  Object.fromEntries(Object.entries(env).filter((e): e is [string, string] => e[1] !== undefined))

export function resolveAntigravityHostHome(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string {
  return platform === 'win32'
    ? (readEnvCaseInsensitive(env, 'USERPROFILE') ??
        readEnvCaseInsensitive(env, 'HOME') ??
        homedir())
    : (env.HOME ?? env.USERPROFILE ?? homedir())
}

function antigravityInstallDirectories(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  const homePath = resolveAntigravityHostHome(env, platform)
  return [
    ...new Set([
      ...(platform === 'win32'
        ? windowsLocalAppDataBinDirectories(definedEnv(env), homePath, 'agy')
        : []),
      join(homePath, '.gemini', 'bin'),
      join(homePath, '.local', 'bin')
    ])
  ]
}

function deleteAlternateCaseKeys(env: NodeJS.ProcessEnv, canonicalKey: string): void {
  const upper = canonicalKey.toUpperCase()
  for (const key of Object.keys(env)) {
    if (key !== canonicalKey && key.toUpperCase() === upper) {
      delete env[key]
    }
  }
}

function envWithInstallDirectoriesOnPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const isWin = platform === 'win32'
  const sep = isWin ? ';' : ':'
  const pathKey = resolvePathEnvKey(env, platform)
  const existing = (readWindowsDiscoveryPath(env, platform) ?? env[pathKey] ?? '')
    .split(sep)
    .filter(Boolean)
  const keys = new Set(existing.map((e) => (isWin ? e.replace(/^"(.*)"$/, '$1').toLowerCase() : e)))
  const missing = antigravityInstallDirectories(env, platform).filter(
    (d) => !keys.has(isWin ? d.toLowerCase() : d)
  )
  if (missing.length === 0) {
    return env
  }
  const nextEnv: NodeJS.ProcessEnv = { ...env, [pathKey]: [...existing, ...missing].join(sep) }
  if (isWin) {
    deleteAlternateCaseKeys(nextEnv, pathKey)
  }
  return nextEnv
}

/** Build the host probe env, scrubbing alternate-case Windows updater flags so disable always wins. */
export function buildAntigravityHostProbeEnv(
  baseEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, ...ANTIGRAVITY_PROBE_ENV }
  if (platform === 'win32') {
    deleteAlternateCaseKeys(env, 'AGY_CLI_DISABLE_AUTO_UPDATE')
  }
  inheritWindowsDiscoveryPath(baseEnv, env, platform)
  return env
}

/** Choose between the host's own agy and Orca's managed copy using the shared version cache. */
export function chooseHostAntigravityProgram(input: {
  ownCommand: string | null
  env: NodeJS.ProcessEnv
  dataDirectory?: string | null
  platform?: NodeJS.Platform
  runCommand?: typeof runProcess
  countUse?: boolean
  wantManagedCopy?: boolean
  loginShellCaptured?: boolean
  signal?: AbortSignal
}) {
  const platform = input.platform ?? process.platform
  const runCommand = input.runCommand ?? runProcess
  return chooseManagedAgentCli({
    agent: 'antigravity',
    ownCommand: input.ownCommand,
    minimumVersion: savedAgyMinimum(platform),
    stayOwnBelowVersion: ANTIGRAVITY_MIN_UNIFIED_SESSION_VERSION,
    readVersion: (program) =>
      readHostAntigravityVersion(program, input.env, {
        platform,
        runCommand,
        signal: input.signal
      }),
    dataDirectory: input.dataDirectory,
    countUse: input.countUse,
    wantManagedCopy: input.wantManagedCopy,
    loginShellCaptured: input.loginShellCaptured
  })
}

async function resolveAntigravityHostProgramChoice(
  command: string,
  options: {
    platform: NodeJS.Platform
    env: NodeJS.ProcessEnv
    resolveCommand?: typeof resolveCommandOnLocalPath
    runCommand?: typeof runProcess
    signal?: AbortSignal
  }
) {
  const { platform, env, runCommand, signal } = options
  const ownCommand = await (options.resolveCommand ?? resolveCommandOnLocalPath)(command, {
    platform,
    env: envWithInstallDirectoriesOnPath(env, platform)
  })
  return chooseHostAntigravityProgram({ ownCommand, env, platform, runCommand, signal })
}

/** Resolve host `agy` on PATH / installer folders, or Orca's managed copy per the shared choice rule. */
export async function resolveAntigravityHostProgram(
  command: string,
  options: Parameters<typeof resolveAntigravityHostProgramChoice>[1]
): Promise<string | null> {
  return (await resolveAntigravityHostProgramChoice(command, options)).command
}

async function hostBinaryFingerprint(program: string): Promise<string | null> {
  try {
    const info = await stat(program)
    return info.isFile()
      ? `${program}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
      : null
  } catch {
    return null
  }
}

export type AntigravityVersionProbeResult = {
  code: number | null
  signal?: NodeJS.Signals | null
  stdout: string
  stderr: string
  timedOut: boolean
  proxyError?: string
  sawModelTurn?: boolean
}

function emptyProbeResult(
  overrides: Partial<AntigravityVersionProbeResult> = {}
): AntigravityVersionProbeResult {
  return { code: null, signal: null, stdout: '', stderr: '', timedOut: false, ...overrides }
}

export type AntigravityVersionCheck =
  | { supported: true; version: string }
  | { supported: false; version: string | null }

/** Skip repeat `agy --version` spawns while the host binary stat fingerprint is unchanged,
 *  remembering both new-enough and too-old versions in the one shared cache. */
export async function readCachedHostAntigravityVersion(
  program: string,
  runCommand: typeof runProcess,
  probeVersion: () => Promise<AntigravityVersionProbeResult>
): Promise<string | null> {
  const key = versionCacheKey(runCommand)
  const fingerprint = await hostBinaryFingerprint(program)
  const cache = verifiedHostVersionsByRunner.get(key)
  const cachedVersion = fingerprint !== null ? cache?.get(fingerprint) : undefined
  if (cachedVersion) {
    return cachedVersion
  }
  const version = parseAntigravityVersionOutput(await probeVersion())
  if (!version) {
    return null
  }
  if (fingerprint !== null) {
    const runnerCache = cache ?? new Map<string, string>()
    verifiedHostVersionsByRunner.set(key, runnerCache)
    const oldest =
      runnerCache.size >= MAX_CACHED_HOST_VERSIONS ? runnerCache.keys().next().value : undefined
    if (oldest !== undefined) {
      runnerCache.delete(oldest)
    }
    runnerCache.set(fingerprint, version)
  }
  return version
}

/** Read a host `agy` binary's version through the shared stat-fingerprinted cache. */
export function readHostAntigravityVersion(
  program: string,
  env: NodeJS.ProcessEnv,
  {
    platform = process.platform,
    runCommand = runProcess,
    signal
  }: { platform?: NodeJS.Platform; runCommand?: typeof runProcess; signal?: AbortSignal } = {}
): Promise<string | null> {
  return readCachedHostAntigravityVersion(program, runCommand, () =>
    runCommand({
      program,
      args: ANTIGRAVITY_VERSION_ARGS,
      env: buildAntigravityHostProbeEnv(env, platform),
      timeoutMs: ANTIGRAVITY_VERSION_TIMEOUT_MS,
      maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
      terminationBarrier: true,
      signal
    }).catch(() => emptyProbeResult())
  )
}

/** Skip repeat `agy --version` spawns while the host binary stat fingerprint is unchanged. */
export async function verifyHostAntigravityVersion(
  program: string,
  runCommand: typeof runProcess,
  probeVersion: () => Promise<AntigravityVersionProbeResult>
): Promise<AntigravityVersionCheck> {
  const version = await readCachedHostAntigravityVersion(program, runCommand, probeVersion)
  return version && hasReachedAppVersion(version, ANTIGRAVITY_MIN_USAGE_VERSION)
    ? { supported: true, version }
    : { supported: false, version }
}

export type HostAntigravityRunOptions = { env?: NodeJS.ProcessEnv; cwd?: string }

export type HostAntigravityRunner = {
  program?: string
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  run: (
    args: readonly string[],
    timeoutMs: number,
    options?: HostAntigravityRunOptions
  ) => Promise<AntigravityVersionProbeResult>
  verifyVersion: () => Promise<AntigravityVersionCheck>
}

export async function prepareHostAntigravityRunner(
  command: string,
  options: {
    platform?: NodeJS.Platform
    resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
    resolveCommand?: typeof resolveCommandOnLocalPath
    runCommand?: typeof runProcess
    networkProxySettings?: AntigravityUsageProxySettings
    signal?: AbortSignal
    now?: () => number
  }
): Promise<HostAntigravityRunner | null> {
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now
  // Why the env agent launches use: agy lives on the login-shell or saved Windows PATH, not Electron's.
  const shellEnv = await (options.resolveEnvironment ?? hostShellEnvironment)()
  const baseEnv = overlayEnvironmentVariables(
    shellEnv,
    resolveAntigravityAgentProxyEnv(options.networkProxySettings, platform),
    platform
  )
  inheritWindowsDiscoveryPath(shellEnv, baseEnv, platform)
  const env = buildAntigravityHostProbeEnv(baseEnv, platform)
  const runCommand =
    options.runCommand ?? (platform === 'win32' ? runWindowsAntigravityProbe : runProcess)
  const choice = await resolveAntigravityHostProgramChoice(command, {
    platform,
    env,
    resolveCommand: options.resolveCommand,
    runCommand,
    signal: options.signal
  })
  const program = choice.command
  if (!program) {
    return null
  }
  // Keep agy out of Electron's install/working directory on Windows while bounding setup waits (#41089).
  const initialCwd = await waitForPromiseWithSignal(
    resolveHiddenProbeCwdAsync(),
    abortSignalWithTimeout(options.signal, 2_000)
  ).catch(() => undefined)
  if (options.signal?.aborted) {
    return null
  }
  const runWithEnv = (args: readonly string[], timeoutMs: number, runEnv = env, cwd = initialCwd) =>
    withHiddenProbeCwdRecovery(
      cwd,
      (nextCwd) =>
        runCommand({
          program,
          args,
          cwd: (cwd = nextCwd ?? cwd),
          env: runEnv,
          timeoutMs,
          maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
          terminationBarrier: true,
          signal: options.signal
        }),
      { signal: options.signal }
    )
  // agy is a Go CLI that reads only proxy env vars; resolve Settings or OS system proxy only for /usage.
  const run: HostAntigravityRunner['run'] = async (args, timeoutMs, runOptions) => {
    const baseRunEnv = runOptions?.env ?? env
    const deadline = now() + timeoutMs
    const resolved = await resolveConfiguredOrSystemProxyEnv(baseRunEnv, {
      settings: options.networkProxySettings,
      targetUrls: ANTIGRAVITY_USAGE_PROXY_PROBE_URLS,
      platform,
      signal: options.signal,
      resolveTimeoutMs: Math.min(DEFAULT_SYSTEM_PROXY_RESOLVE_TIMEOUT_MS, Math.max(0, timeoutMs))
    })
    if (options.signal?.aborted) {
      return emptyProbeResult()
    }
    if (resolved.source === 'unsupported-system-proxy') {
      return emptyProbeResult({ proxyError: ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON })
    }
    if (resolved.source === 'conflicting-system-proxy') {
      return emptyProbeResult({ proxyError: ANTIGRAVITY_CONFLICTING_SYSTEM_PROXY_REASON })
    }
    const attempts = [resolved.env ?? baseRunEnv, ...resolved.fallbackEnvs]
    let result = emptyProbeResult({ timedOut: true })
    let sawModelTurn = false
    for (let i = 0; i < attempts.length; i += 1) {
      const remainingMs = deadline - now()
      if (i === 0 ? remainingMs <= 0 : remainingMs < MIN_PROXY_FAILOVER_REMAINING_MS) {
        break
      }
      result = await runWithEnv(args, remainingMs, attempts[i]!, runOptions?.cwd)
      sawModelTurn ||= stdoutShowsModelTurn(result.stdout)
      const done =
        i + 1 === attempts.length ||
        options.signal?.aborted ||
        result.timedOut ||
        result.code === 0 ||
        sawModelTurn ||
        parseAntigravityUsageStdout(result.stdout) !== null ||
        stderrShowsInteractiveSignIn(result.stderr) ||
        !shouldRetrySystemProxyConnectionFailure(`${result.stdout}\n${result.stderr}`)
      if (done) {
        break
      }
    }
    return sawModelTurn ? { ...result, sawModelTurn: true } : result
  }
  const verifyVersion = async () => {
    const check = await verifyHostAntigravityVersion(program, runCommand, () =>
      runWithEnv(ANTIGRAVITY_VERSION_ARGS, ANTIGRAVITY_VERSION_TIMEOUT_MS, env)
    )
    if (choice.mayMarkPrivateLoginReady) {
      noteStockAgyVersion(check.version)
    }
    return check
  }
  return {
    program,
    homePath: resolveAntigravityHostHome(env, platform),
    env,
    platform,
    run,
    verifyVersion
  }
}
