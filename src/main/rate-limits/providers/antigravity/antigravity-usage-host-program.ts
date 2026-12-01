import { stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { NetworkProxySettings } from '../../../../shared/network/network-proxy'
import { windowsLocalAppDataBinDirectories } from '../../../acp/launch/acp-windows-install-directories'
import { resolveCommandOnLocalPath } from '../../../ipc/command-path/command-path-resolver'
import { withConfiguredProxyEnv } from '../../../network/configured-proxy-child-env'
import { resolvePathEnvKey } from '../../../pty/environment/windows-path-segment-merge'
import { hostShellEnvironment } from '../../../runtime/agent-session/environment/structured-agent-shell-environment'
import { ANTIGRAVITY_ACP_ARGS, ANTIGRAVITY_PROBE_ENV } from './antigravity-usage-command'

const MAX_CACHED_UNADVERTISED_BINARIES = 16

// Skip repeat `agy acp` spawns while an unchanged host binary does not advertise `_meta.antigravity.quota`.
const unadvertisedHostBinaries = new Map<string, true>()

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

export function definedEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  const defined: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) {
      defined[key] = value
    }
  }
  return defined
}

function antigravityInstallDirectories(
  env: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  const homePath =
    platform === 'win32'
      ? (readEnvCaseInsensitive(env, 'USERPROFILE') ??
        readEnvCaseInsensitive(env, 'HOME') ??
        homedir())
      : (env.HOME ?? env.USERPROFILE ?? homedir())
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

function alternateCaseAutoUpdateKeys(
  baseEnv: NodeJS.ProcessEnv,
  inheritedEnv: NodeJS.ProcessEnv,
  platform: NodeJS.Platform
): string[] {
  if (platform !== 'win32') {
    return []
  }
  return [...new Set([...Object.keys(baseEnv), ...Object.keys(inheritedEnv)])].filter(
    (key) =>
      key.toUpperCase() === 'AGY_CLI_DISABLE_AUTO_UPDATE' && key !== 'AGY_CLI_DISABLE_AUTO_UPDATE'
  )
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

export async function hostBinaryFingerprint(program: string): Promise<string | null> {
  try {
    const info = await stat(program)
    return info.isFile()
      ? `${program}\0${info.dev}:${info.ino}:${info.size}:${info.mtimeMs}:${info.ctimeMs}`
      : null
  } catch {
    return null
  }
}

export function isHostAntigravityAcpQuotaUnadvertised(fingerprint: string | null): boolean {
  return fingerprint !== null && unadvertisedHostBinaries.has(fingerprint)
}

export function markHostAntigravityAcpQuotaUnadvertised(fingerprint: string | null): void {
  if (fingerprint === null) {
    return
  }
  if (unadvertisedHostBinaries.has(fingerprint)) {
    return
  }
  if (unadvertisedHostBinaries.size >= MAX_CACHED_UNADVERTISED_BINARIES) {
    const oldest = unadvertisedHostBinaries.keys().next().value
    if (oldest !== undefined) {
      unadvertisedHostBinaries.delete(oldest)
    }
  }
  unadvertisedHostBinaries.set(fingerprint, true)
}

export function clearHostAntigravityAcpQuotaUnadvertised(fingerprint: string | null): void {
  if (fingerprint !== null) {
    unadvertisedHostBinaries.delete(fingerprint)
  }
}

export type HostAntigravityAcpLaunch = {
  command: string
  args: string[]
  env: Record<string, string>
  envToDelete: string[]
  fingerprint: string | null
}

export async function prepareHostAntigravityAcpLaunch(
  command: string,
  options: {
    platform?: NodeJS.Platform
    resolveEnvironment?: () => Promise<NodeJS.ProcessEnv>
    resolveCommand?: typeof resolveCommandOnLocalPath
    networkProxySettings?: NetworkProxySettings
  }
): Promise<HostAntigravityAcpLaunch | null> {
  const platform = options.platform ?? process.platform
  const resolveEnvironment = options.resolveEnvironment ?? (() => hostShellEnvironment())
  const baseEnv = await resolveEnvironment()
  // Why the env agent launches use: agy lives on the login-shell or saved Windows PATH, not Electron's.
  const env = buildAntigravityHostProbeEnv(baseEnv, platform)
  const program = await resolveAntigravityHostProgram(command, {
    platform,
    env,
    resolveCommand: options.resolveCommand
  })
  if (!program) {
    return null
  }
  // agy is a Go CLI that reads only proxy env vars; WSL runs keep the guest's own proxy env.
  const probeEnv = withConfiguredProxyEnv(env, options.networkProxySettings) ?? env
  const fingerprint = await hostBinaryFingerprint(program)
  return {
    command: program,
    args: [...ANTIGRAVITY_ACP_ARGS],
    env: definedEnv(probeEnv),
    envToDelete: alternateCaseAutoUpdateKeys(baseEnv, process.env, platform),
    fingerprint
  }
}
