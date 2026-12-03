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
import { resolveConfiguredOrSystemProxyEnv } from '../../../network/system-proxy-child-env'
import { shouldRetrySystemProxyConnectionFailure } from '../../../network/system-proxy-pac-rules'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  ANTIGRAVITY_MIN_USAGE_VERSION,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
  ANTIGRAVITY_USAGE_PROXY_PROBE_URLS,
  ANTIGRAVITY_VERSION_ARGS,
  ANTIGRAVITY_VERSION_TIMEOUT_MS
} from './antigravity-usage-command'
import { ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON } from './antigravity-usage-error'

const MAX_CACHED_HOST_VERSIONS = 16

// Keyed by runner so production `runProcess` shares one bounded cache while test mocks stay isolated.
const verifiedHostVersionsByRunner = new WeakMap<typeof runProcess, Map<string, string>>()

function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  if (env[key] !== undefined) {
    return env[key]
  }
  const upperKey = key.toUpperCase()
  return Object.entries(env).find(([envKey]) => envKey.toUpperCase() === upperKey)?.[1]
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
  const directories = [
    ...(platform === 'win32'
      ? windowsLocalAppDataBinDirectories(definedEnv(env), homePath, 'agy')
      : []),
    join(homePath, '.local', 'bin')
  ]
  return [...new Set(directories)]
}

function envWithInstallDirectoriesOnPath(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): NodeJS.ProcessEnv {
  const installDirs = antigravityInstallDirectories(env, platform)
  if (installDirs.length === 0) {
    return env
  }
  const isWin = platform === 'win32'
  const pathDelimiter = isWin ? ';' : ':'
  const pathKey = resolvePathEnvKey(env, platform)
  const existingPath = env[pathKey] ?? ''
  const existingEntries = existingPath.split(pathDelimiter).filter(Boolean)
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
    for (const key of Object.keys(nextEnv)) {
      if (key !== pathKey && key.toUpperCase() === 'PATH') {
        delete nextEnv[key]
      }
    }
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
    for (const key of Object.keys(env)) {
      if (
        key.toUpperCase() === 'AGY_CLI_DISABLE_AUTO_UPDATE' &&
        key !== 'AGY_CLI_DISABLE_AUTO_UPDATE'
      ) {
        delete env[key]
      }
    }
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
  const resolveCommand = options.resolveCommand ?? resolveCommandOnLocalPath
  return resolveCommand(command, {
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
}

/** Skip repeat `agy --version` spawns while the host binary stat fingerprint is unchanged. */
export async function verifyHostAntigravityVersion(
  program: string,
  runCommand: typeof runProcess,
  probeVersion: () => Promise<AntigravityVersionProbeResult>
): Promise<{ supported: true; version: string } | { supported: false; version: string | null }> {
  const fingerprint = await hostBinaryFingerprint(program)
  const cache = verifiedHostVersionsByRunner.get(runCommand)
  if (fingerprint !== null) {
    const cachedVersion = cache?.get(fingerprint)
    if (cachedVersion) {
      return { supported: true, version: cachedVersion }
    }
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
    let runnerCache = cache
    if (!runnerCache) {
      runnerCache = new Map<string, string>()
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
  verifyVersion: () => Promise<
    { supported: true; version: string } | { supported: false; version: string | null }
  >
}

export async function prepareHostAntigravityRunner(
  command: string,
  options: {
    platform?: NodeJS.Platform
    resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
    resolveCommand?: typeof resolveCommandOnLocalPath
    runCommand?: typeof runProcess
    networkProxySettings?: NetworkProxySettings
    signal?: AbortSignal
  }
): Promise<HostAntigravityRunner | null> {
  const platform = options.platform ?? process.platform
  const resolveEnvironment = options.resolveEnvironment ?? (() => hostShellEnvironment())
  // Why the env agent launches use: agy lives on the login-shell or saved Windows PATH, not Electron's.
  const env = buildAntigravityHostProbeEnv(await resolveEnvironment(), platform)
  const program = await resolveAntigravityHostProgram(command, {
    platform,
    env,
    resolveCommand: options.resolveCommand
  })
  if (!program) {
    return null
  }
  const homePath = resolveAntigravityHostHome(env, platform)
  const runCommand = options.runCommand ?? runProcess
  const runWithEnv = (
    args: readonly string[],
    timeoutMs: number,
    runEnv: NodeJS.ProcessEnv
  ): Promise<AntigravityVersionProbeResult> =>
    runCommand({
      program,
      args,
      env: runEnv,
      timeoutMs,
      maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
      signal: options.signal
    })
  // agy is a Go CLI that reads only proxy env vars; resolve Settings or OS system proxy only for /usage.
  const run: HostAntigravityRunner['run'] = async (args, timeoutMs) => {
    const resolved = await resolveConfiguredOrSystemProxyEnv(env, {
      settings: options.networkProxySettings,
      targetUrls: ANTIGRAVITY_USAGE_PROXY_PROBE_URLS,
      platform,
      signal: options.signal
    })
    if (options.signal?.aborted) {
      return { code: null, signal: null, stdout: '', stderr: '', timedOut: false }
    }
    if (resolved.source === 'unsupported-system-proxy') {
      return {
        code: null,
        signal: null,
        stdout: '',
        stderr: '',
        timedOut: false,
        proxyError: ANTIGRAVITY_UNSUPPORTED_SYSTEM_PROXY_REASON
      }
    }
    const attempts = [resolved.env ?? env, ...resolved.fallbackEnvs]
    let result = await runWithEnv(args, timeoutMs, attempts[0])
    for (const fallbackEnv of attempts.slice(1)) {
      if (
        options.signal?.aborted ||
        result.timedOut ||
        result.code === 0 ||
        !shouldRetrySystemProxyConnectionFailure(`${result.stdout}\n${result.stderr}`)
      ) {
        break
      }
      result = await runWithEnv(args, timeoutMs, fallbackEnv)
    }
    return result
  }
  return {
    homePath,
    env,
    platform,
    run,
    verifyVersion: () =>
      verifyHostAntigravityVersion(program, runCommand, () =>
        runWithEnv(ANTIGRAVITY_VERSION_ARGS, ANTIGRAVITY_VERSION_TIMEOUT_MS, env)
      )
  }
}
