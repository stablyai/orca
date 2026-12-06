import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  hasReachedAppVersion,
  parseCliVersion
} from '../../../../shared/app-lifecycle/identity/app-version'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { windowsLocalAppDataBinDirectories } from '../../../acp/launch/acp-windows-install-directories'
import { resolveCommandOnLocalPath } from '../../../ipc/command-path/command-path-resolver'
import { shouldRetrySystemProxyConnectionFailure } from '../../../network/system-proxy-pac-rules'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  ANTIGRAVITY_MIN_USAGE_VERSION,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
  ANTIGRAVITY_VERSION_ARGS,
  ANTIGRAVITY_VERSION_TIMEOUT_MS
} from './antigravity-usage-command'
import { stderrShowsInteractiveSignIn } from './antigravity-usage-error'
import { scrubProxyCredentialsFromText } from '../../../../shared/agent-accounts/antigravity/antigravity-account-proxy'
import type { AntigravityIsolatedProbeAccount } from '../../../antigravity/native-account-usage-reading'
import {
  buildIsolatedUsageProbeEnv,
  resolveAntigravityProbeAttemptEnvs
} from './antigravity-usage-probe-env'
import { parseAntigravityUsageStdout, stdoutShowsModelTurn } from './antigravity-usage-response'

const MAX_CACHED_HOST_VERSIONS = 16
// Warm agy /usage reads take ~2.1–2.6s; skip failover spawns that cannot finish before the deadline.
const MIN_PROXY_FAILOVER_REMAINING_MS = 3_000

// Keyed by runner so production `runProcess` shares one bounded cache while test mocks stay isolated.
const verifiedHostVersionsByRunner = new WeakMap<typeof runProcess, Map<string, string>>()

function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const upperKey = key.toUpperCase()
  return env[key] ?? Object.entries(env).find(([envKey]) => envKey.toUpperCase() === upperKey)?.[1]
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return Object.fromEntries(
    Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined)
  )
}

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
  const installDirs = antigravityInstallDirectories(env, platform)
  const isWin = platform === 'win32'
  const pathDelimiter = isWin ? ';' : ':'
  const pathKey = resolvePathEnvKey(env, platform)
  const existingEntries = (env[pathKey] ?? '').split(pathDelimiter).filter(Boolean)
  const existingKeys = new Set(
    existingEntries.map((entry) => (isWin ? entry.replace(/^"(.*)"$/, '$1').toLowerCase() : entry))
  )
  const missingDirs = installDirs.filter(
    (dir) => !existingKeys.has(isWin ? dir.toLowerCase() : dir)
  )
  if (missingDirs.length === 0) {
    return env
  }
  const nextEnv: NodeJS.ProcessEnv = {
    ...env,
    [pathKey]: [...existingEntries, ...missingDirs].join(pathDelimiter)
  }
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
  const env: NodeJS.ProcessEnv = { ...baseEnv }
  if (platform === 'win32') {
    deleteAlternateCaseKeys(env, 'AGY_CLI_DISABLE_AUTO_UPDATE')
  }
  return { ...env, ...ANTIGRAVITY_PROBE_ENV }
}

/** Resolve host `agy` on PATH first, then in its native Windows/POSIX installer folders. */
export async function resolveAntigravityHostProgram(
  command: string,
  options: {
    platform: NodeJS.Platform
    env: NodeJS.ProcessEnv
    resolveCommand?: typeof resolveCommandOnLocalPath
  }
): Promise<string | null> {
  return (options.resolveCommand ?? resolveCommandOnLocalPath)(command, {
    platform: options.platform,
    env: envWithInstallDirectoriesOnPath(options.env, options.platform)
  })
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

/** Skip repeat `agy --version` spawns while the host binary stat fingerprint is unchanged. */
export async function verifyHostAntigravityVersion(
  program: string,
  runCommand: typeof runProcess,
  probeVersion: () => Promise<AntigravityVersionProbeResult>
): Promise<AntigravityVersionCheck> {
  const fingerprint = await hostBinaryFingerprint(program)
  const cache = verifiedHostVersionsByRunner.get(runCommand)
  const cachedVersion = fingerprint !== null ? cache?.get(fingerprint) : undefined
  if (cachedVersion) {
    return { supported: true, version: cachedVersion }
  }
  const versionRun = await probeVersion()
  const version =
    versionRun.code === 0 && !versionRun.timedOut && !versionRun.signal
      ? parseCliVersion(versionRun.stdout.trim() ? versionRun.stdout : versionRun.stderr)
      : null
  if (!version || !hasReachedAppVersion(version, ANTIGRAVITY_MIN_USAGE_VERSION)) {
    return { supported: false, version }
  }
  if (fingerprint !== null) {
    const runnerCache = cache ?? new Map<string, string>()
    if (!cache) {
      verifiedHostVersionsByRunner.set(runCommand, runnerCache)
    }
    if (runnerCache.size >= MAX_CACHED_HOST_VERSIONS) {
      const oldest = runnerCache.keys().next().value
      if (oldest !== undefined) {
        runnerCache.delete(oldest)
      }
    }
    runnerCache.set(fingerprint, version)
  }
  return { supported: true, version }
}

export type HostAntigravityRunner = {
  homePath: string
  env: NodeJS.ProcessEnv
  platform: NodeJS.Platform
  run: (args: readonly string[], timeoutMs: number) => Promise<AntigravityVersionProbeResult>
  verifyVersion: () => Promise<AntigravityVersionCheck>
}

export async function prepareHostAntigravityRunner(
  command: string,
  options: {
    platform?: NodeJS.Platform
    resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
    resolveCommand?: typeof resolveCommandOnLocalPath
    runCommand?: typeof runProcess
    networkProxySettings?: NetworkProxySettings
    isolatedAccount?: AntigravityIsolatedProbeAccount | null
    signal?: AbortSignal
    now?: () => number
  }
): Promise<HostAntigravityRunner | null> {
  const platform = options.platform ?? process.platform
  const now = options.now ?? Date.now
  // Resolve host `agy` binary FIRST against real host USERPROFILE/HOME/PATH before any home override.
  const hostEnv = buildAntigravityHostProbeEnv(
    await (options.resolveEnvironment ?? hostShellEnvironment)(),
    platform
  )
  const program = await resolveAntigravityHostProgram(command, {
    platform,
    env: hostEnv,
    resolveCommand: options.resolveCommand
  })
  if (!program) {
    return null
  }
  const isolated = options.isolatedAccount ?? null
  const env = isolated?.usageHomePath
    ? buildIsolatedUsageProbeEnv(hostEnv, isolated.usageHomePath, platform)
    : hostEnv
  const runCommand = options.runCommand ?? runProcess
  const runWithEnv = (args: readonly string[], timeoutMs: number, runEnv: NodeJS.ProcessEnv) =>
    runCommand({
      program,
      args,
      env: runEnv,
      timeoutMs,
      maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
      signal: options.signal
    })
  // agy is a Go CLI that reads only proxy env vars; per-account proxy is strictly fail-closed with zero fallbacks.
  const run: HostAntigravityRunner['run'] = async (args, timeoutMs) => {
    const deadline = now() + timeoutMs
    const envResolution = await resolveAntigravityProbeAttemptEnvs({
      env,
      isolated,
      networkProxySettings: options.networkProxySettings,
      platform,
      signal: options.signal,
      timeoutMs
    })
    if (envResolution.kind === 'error') {
      return emptyProbeResult(
        envResolution.proxyError ? { proxyError: envResolution.proxyError } : {}
      )
    }
    const attempts = envResolution.attempts
    let result = emptyProbeResult({ timedOut: true })
    let sawModelTurn = false
    for (let i = 0; i < attempts.length; i += 1) {
      const remainingMs = deadline - now()
      if (i === 0 ? remainingMs <= 0 : remainingMs < MIN_PROXY_FAILOVER_REMAINING_MS) {
        break
      }
      result = await runWithEnv(args, remainingMs, attempts[i]!)
      if (result.stderr) {
        result = { ...result, stderr: scrubProxyCredentialsFromText(result.stderr) }
      }
      if (stdoutShowsModelTurn(result.stdout)) {
        sawModelTurn = true
      }
      if (
        i + 1 === attempts.length ||
        options.signal?.aborted ||
        result.timedOut ||
        result.code === 0 ||
        parseAntigravityUsageStdout(result.stdout) !== null ||
        sawModelTurn ||
        stderrShowsInteractiveSignIn(result.stderr) ||
        !shouldRetrySystemProxyConnectionFailure(`${result.stdout}\n${result.stderr}`)
      ) {
        break
      }
    }
    return sawModelTurn ? { ...result, sawModelTurn: true } : result
  }
  return {
    homePath: isolated?.usageHomePath ?? resolveAntigravityHostHome(env, platform),
    env,
    platform,
    run,
    verifyVersion: () =>
      verifyHostAntigravityVersion(program, runCommand, () =>
        runWithEnv(ANTIGRAVITY_VERSION_ARGS, ANTIGRAVITY_VERSION_TIMEOUT_MS, hostEnv)
      )
  }
}
