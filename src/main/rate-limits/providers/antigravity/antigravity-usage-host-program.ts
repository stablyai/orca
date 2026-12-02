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
import { withConfiguredProxyEnv } from '../../../network/configured-proxy-child-env'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  ANTIGRAVITY_MIN_USAGE_VERSION,
  ANTIGRAVITY_PROBE_ENV,
  ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
  ANTIGRAVITY_VERSION_ARGS,
  ANTIGRAVITY_VERSION_TIMEOUT_MS
} from './antigravity-usage-command'

const MAX_CACHED_HOST_VERSIONS = 16

// Keyed by runner so production `runProcess` shares one bounded cache while test mocks stay isolated.
const verifiedHostVersionsByRunner = new WeakMap<typeof runProcess, Map<string, string>>()

function readEnvCaseInsensitive(env: NodeJS.ProcessEnv, key: string): string | undefined {
  const direct = env[key]
  if (direct !== undefined) {
    return direct
  }
  const upperKey = key.toUpperCase()
  for (const [envKey, value] of Object.entries(env)) {
    if (envKey.toUpperCase() === upperKey) {
      return value
    }
  }
  return undefined
}

function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const defined: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      defined[key] = value
    }
  }
  return defined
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
  // agy is a Go CLI that reads only proxy env vars; WSL runs keep the guest's own proxy env.
  const probeEnv = withConfiguredProxyEnv(env, options.networkProxySettings) ?? env
  const runCommand = options.runCommand ?? runProcess
  const run: HostAntigravityRunner['run'] = (args, timeoutMs) =>
    runCommand({
      program,
      args,
      env: probeEnv,
      timeoutMs,
      maxOutputBytes: ANTIGRAVITY_USAGE_MAX_OUTPUT_BYTES,
      signal: options.signal
    })
  return {
    homePath,
    env: probeEnv,
    platform,
    run,
    verifyVersion: () =>
      verifyHostAntigravityVersion(program, runCommand, () =>
        run(ANTIGRAVITY_VERSION_ARGS, ANTIGRAVITY_VERSION_TIMEOUT_MS)
      )
  }
}
