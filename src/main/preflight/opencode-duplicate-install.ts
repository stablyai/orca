import { homedir } from 'node:os'
import path from 'node:path'
import { runProcess } from '@orca/process-host'
import {
  decideOpenCodeDuplicate,
  OPENCODE_INSTALL_NOT_DUPLICATE,
  type OpenCodeDuplicateInstall
} from '../../shared/agent-launch/picker/opencode-duplicate-picker'
import { resolveExecutableCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { buildPosixFallbackPathPrelude } from '../../shared/shell/command-resolution/posix-version-manager-bin-dirs'
import { buildPosixCommandPathLookupScript } from '../../shared/shell/command-resolution/posix-command-path-lookup'
import { quotePosixShell } from '../../shared/shell/launch/shell-argument-quoting'
import { buildWslExecArgs } from '../../shared/shell/wsl/wsl-login-shell-command'
import { hydrateShellPathForAgentDetection } from '../ipc/command-path/agent-detection-shell-path'
import {
  getPreflightWslTarget,
  type PreflightRuntimeContext
} from '../ipc/preflight/preflight-runtime-target'
import {
  createWindowsAppPathSnapshot,
  withWindowsDiscoveryPath
} from '../pty/environment/windows-app-path'
import { mergePersistedWindowsPathAsync } from '../pty/environment/windows-environment-path'
import {
  readGuestWindowsDriveMountsAsync,
  withoutWindowsDriveMountDirs
} from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { signalWslDistroLaunched } from '../wsl/discovery/wsl-distro-launch-signal'
import { resolveWslExecutablePathAsync } from '../wsl/execution/wsl-executable-path'
import { peekWslGuestEnvironment } from '../wsl/execution/wsl-guest-environment'
import { resolveWslInteropSpawnCwdAsync } from '../wsl/execution/wsl-interop-spawn-directory'
import { probeOpenCodeCliVersion } from '../opencode/model-launch/opencode-cli-version'
import type { InstalledAgentDetectionOptions } from './installed-agent-detection'
import {
  aliasSameInstall,
  parseOverrideCommand,
  parseWslDuplicate,
  sameResolvedFile,
  WSL_PREFIX,
  WSL_SIBLING_WRAPPER_ERE
} from './opencode-duplicate-install-paths'

export {
  isMultiToolShimLauncher,
  openCodePathsShareInstall,
  parseWslDuplicate
} from './opencode-duplicate-install-paths'

const CACHE_TTL_MS = 30_000
const MAX_CACHE_ENTRIES = 32
const WSL_TIMEOUT_MS = 10_000

type CacheEntry = {
  result: OpenCodeDuplicateInstall
  expiresAt: number
}

const duplicateCache = new Map<string, CacheEntry>()
const duplicateInFlight = new Map<string, Promise<OpenCodeDuplicateInstall>>()
let cacheEpoch = 0

export function invalidateOpenCodeDuplicateCache(): void {
  duplicateCache.clear()
  duplicateInFlight.clear()
  cacheEpoch += 1
}

async function buildAsyncLocalEnv(): Promise<NodeJS.ProcessEnv> {
  if (process.platform !== 'win32') {
    const mounts = await readGuestWindowsDriveMountsAsync()
    if (mounts.length === 0) {
      return process.env
    }
    const env: Record<string, string> = {}
    for (const [key, value] of Object.entries(process.env)) {
      if (value !== undefined) {
        env[key] = value
      }
    }
    env.PATH = withoutWindowsDriveMountDirs(env.PATH ?? '', mounts)
    return env
  }
  const env = createWindowsAppPathSnapshot(process.env)
  await mergePersistedWindowsPathAsync(env)
  return withWindowsDiscoveryPath(env) ?? env
}

function localPathEnv(env: NodeJS.ProcessEnv | undefined, homePath: string): string | undefined {
  const base = env?.PATH ?? env?.Path
  if (process.platform !== 'win32') {
    return base
  }
  const openCodeBin = path.join(homePath, '.opencode', 'bin')
  return [base, openCodeBin].filter(Boolean).join(path.delimiter) || undefined
}

async function localProgram(
  command: string,
  pathEnv: string | undefined,
  homePath: string
): Promise<string | null> {
  const resolved = await resolveExecutableCommandAsync(command, {
    ...(pathEnv ? { pathEnv } : {}),
    homePath
  })
  return resolved && path.isAbsolute(resolved) ? resolved : null
}

async function localVersion(program: string, env: NodeJS.ProcessEnv): Promise<string | null> {
  const capabilities = await probeOpenCodeCliVersion({ executablePath: program, env })
  return capabilities.version
}

async function readLocalDuplicate(
  opencodeCmd: string,
  opencode2Cmd: string
): Promise<OpenCodeDuplicateInstall> {
  const env = await buildAsyncLocalEnv()
  const homePath = homedir()
  const pathEnv = localPathEnv(env, homePath)
  const [opencode, opencode2] = await Promise.all([
    localProgram(opencodeCmd, pathEnv, homePath),
    localProgram(opencode2Cmd, pathEnv, homePath)
  ])
  if (!opencode || !opencode2) {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  if (await sameResolvedFile(opencode, opencode2)) {
    const version = await localVersion(opencode, env)
    return decideOpenCodeDuplicate({
      bothFound: true,
      sameFile: true,
      aliasSameInstall: false,
      opencodeVersion: version,
      opencode2Version: version
    })
  }
  const [alias, opencodeVersion, opencode2Version] = await Promise.all([
    aliasSameInstall(opencode, opencode2),
    localVersion(opencode, env),
    localVersion(opencode2, env)
  ])
  return decideOpenCodeDuplicate({
    bothFound: true,
    sameFile: false,
    aliasSameInstall: alias,
    opencodeVersion,
    opencode2Version
  })
}

async function readWslDuplicate(
  distro: string | undefined,
  opencode: string,
  opencode2: string
): Promise<OpenCodeDuplicateInstall> {
  const lookup = buildPosixCommandPathLookupScript(
    { kind: 'shell-variable', name: 'cmd' },
    { skipWindowsMountDirs: true }
  )
  const script = [
    buildPosixFallbackPathPrelude(),
    `cmd=${quotePosixShell(opencode)}`,
    lookup,
    'opencode_resolved=$resolved',
    `cmd=${quotePosixShell(opencode2)}`,
    lookup,
    'opencode2_resolved=$resolved',
    'if [ -n "$opencode_resolved" ] && [ -n "$opencode2_resolved" ]; then',
    'opencode_real=$(realpath "$opencode_resolved" 2>/dev/null || printf %s "$opencode_resolved")',
    'opencode2_real=$(realpath "$opencode2_resolved" 2>/dev/null || printf %s "$opencode2_resolved")',
    'alias=0',
    'if [ "$opencode_real" != "$opencode2_real" ] && [ -f "$opencode2_resolved" ]; then',
    'size=$(wc -c < "$opencode2_resolved" 2>/dev/null | tr -dc "0-9")',
    'if [ -n "$size" ] && [ "$size" -le 4096 ]; then',
    'sibling=$(dirname "$opencode2_resolved")/opencode',
    'if [ -f "$sibling" ]; then',
    'sibling_real=$(realpath "$sibling" 2>/dev/null || printf %s "$sibling")',
    'if [ "$sibling_real" = "$opencode_real" ]; then',
    `if grep -Eq ${quotePosixShell(WSL_SIBLING_WRAPPER_ERE)} "$opencode2_resolved" 2>/dev/null || grep -Fq "$opencode_resolved" "$opencode2_resolved" 2>/dev/null || grep -Fq "$opencode_real" "$opencode2_resolved" 2>/dev/null; then alias=1; fi`,
    'fi',
    'fi',
    'fi',
    'fi',
    'opencode_ver=$("$opencode_resolved" --version 2>/dev/null | head -n 1 || true)',
    'if [ "$opencode_real" = "$opencode2_real" ]; then',
    'case "$opencode_real" in',
    '*/mise|*/volta-shim) opencode2_ver=$("$opencode2_resolved" --version 2>/dev/null | head -n 1 || true) ;;',
    '*) opencode2_ver=$opencode_ver ;;',
    'esac',
    'else',
    'opencode2_ver=$("$opencode2_resolved" --version 2>/dev/null | head -n 1 || true)',
    'fi',
    `printf '${WSL_PREFIX}opencode\\t%s\\t%s\\t%s\\t%s\\n' "$opencode_resolved" "$opencode_real" "$alias" "$opencode_ver"`,
    `printf '${WSL_PREFIX}opencode2\\t%s\\t%s\\t%s\\t%s\\n' "$opencode2_resolved" "$opencode2_real" "$alias" "$opencode2_ver"`,
    'fi'
  ].join('\n')
  try {
    const guestEnv = peekWslGuestEnvironment(distro)
    const guestArgv = guestEnv
      ? [guestEnv.envBinary, `PATH=${guestEnv.path}`, `HOME=${guestEnv.home}`, 'sh', '-s', '--']
      : ['sh', '-s', '--']
    const [program, cwd] = await Promise.all([
      resolveWslExecutablePathAsync(),
      resolveWslInteropSpawnCwdAsync()
    ])
    const result = await runProcess({
      program,
      args: buildWslExecArgs(distro, guestArgv),
      cwd,
      env: { ...process.env, WSL_UTF8: '1' },
      input: script,
      timeoutMs: WSL_TIMEOUT_MS,
      terminationBarrier: true
    })
    signalWslDistroLaunched(distro)
    if (result.timedOut || result.code !== 0) {
      return OPENCODE_INSTALL_NOT_DUPLICATE
    }
    return parseWslDuplicate(result.stdout)
  } catch {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
}

function storeCachedResult(key: string, result: OpenCodeDuplicateInstall): void {
  const now = Date.now()
  for (const [entryKey, entry] of duplicateCache) {
    if (entry.expiresAt <= now) {
      duplicateCache.delete(entryKey)
    }
  }
  if (duplicateCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = duplicateCache.keys().next().value
    if (oldestKey !== undefined) {
      duplicateCache.delete(oldestKey)
    }
  }
  duplicateCache.set(key, { result, expiresAt: now + CACHE_TTL_MS })
}

export async function readOpenCodeDuplicateInstall(
  context?: PreflightRuntimeContext,
  options?: InstalledAgentDetectionOptions
): Promise<OpenCodeDuplicateInstall> {
  const wsl = getPreflightWslTarget(context)
  const platform: NodeJS.Platform = wsl ? 'linux' : process.platform
  const opencodeParsed = parseOverrideCommand('opencode', options?.agentCmdOverrides, platform)
  const opencode2Parsed = parseOverrideCommand('opencode2', options?.agentCmdOverrides, platform)
  if (opencodeParsed.kind !== 'executable' || opencode2Parsed.kind !== 'executable') {
    return OPENCODE_INSTALL_NOT_DUPLICATE
  }
  const opencodeCmd = opencodeParsed.command
  const opencode2Cmd = opencode2Parsed.command
  const cacheKey = JSON.stringify([
    wsl ? `wsl:${wsl.distro ?? ''}` : 'local',
    opencodeCmd,
    opencode2Cmd
  ])
  const cached = duplicateCache.get(cacheKey)
  if (cached && cached.expiresAt > Date.now()) {
    return cached.result
  }
  const existing = duplicateInFlight.get(cacheKey)
  if (existing) {
    return existing
  }
  const epochAtStart = cacheEpoch
  const run = (async (): Promise<OpenCodeDuplicateInstall> => {
    await hydrateShellPathForAgentDetection(context)
    const result = wsl
      ? await readWslDuplicate(wsl.distro, opencodeCmd, opencode2Cmd)
      : await readLocalDuplicate(opencodeCmd, opencode2Cmd)
    if (epochAtStart === cacheEpoch) {
      storeCachedResult(cacheKey, result)
    }
    return result
  })().finally(() => {
    if (duplicateInFlight.get(cacheKey) === run) {
      duplicateInFlight.delete(cacheKey)
    }
  })
  duplicateInFlight.set(cacheKey, run)
  return run
}
