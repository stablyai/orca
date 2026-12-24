import {
  resolveCliCommandAsync,
  type AsyncResolveCommandOptions
} from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  runCliFsReadsAsync,
  type CliFsReads
} from '../../shared/shell/command-resolution/cli-fs-reads'
import {
  findCliCommand,
  resolveCliCommand
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { isCodexAppFallback } from '../../shared/shell/command-resolution/codex-app-launcher'
import {
  isUnderWindowsDriveMount,
  readGuestWindowsDriveMountsAsync,
  resolveGuestNativeProgram,
  resolveGuestNativeProgramAsync
} from '../wsl/filesystem/wsl-guest-windows-drive-path'
import { WINDOWS_ONLY_AGENT_CLI_DIR } from './windows-only-agent-cli'
import { isAbsolute, resolve } from 'node:path'
import {
  installedManagedAgentCommand,
  managedAgentCommand,
  type ManagedAgentCliId
} from '../managed-agent-cli/managed-agent-cli-registry'
import { probeOpenCodeCliVersion } from '../opencode/model-launch/opencode-cli-version'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-app-path'

export {
  getVersionManagerBinPaths,
  resolveCliCommand,
  resolveCliCommands,
  resolveExecutableCommand,
  withCliRuntimeOnPath
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
export { WINDOWS_ONLY_AGENT_CLI_DIR } from './windows-only-agent-cli'

type ResolveCommandOptions = NonNullable<Parameters<typeof resolveCliCommand>[1]>

function withDefaultWindowsDiscoveryPath<T extends ResolveCommandOptions>(options: T): T {
  const platform = options.platform ?? process.platform
  if (platform !== 'win32' || options.pathEnv !== undefined) {
    return options
  }
  const pathEnv = readWindowsDiscoveryPath(process.env, platform)
  return pathEnv !== undefined ? { ...options, pathEnv } : options
}

/**
 * On a WSL-host orcad, a Windows-only copy reads as not installed: a path every spawn (ENOENT) and
 * stat reports missing, never a bare name the spawn's own PATH search would take to the Windows
 * shim. Unchanged wherever there are no Windows drive mounts.
 */
export function resolveGuestNativeAgentCommand(
  name: string,
  options: ResolveCommandOptions = {},
  mounts?: readonly string[]
): string {
  return (
    resolveGuestNativeProgram(name, options, resolveCliCommand, mounts) ??
    `${WINDOWS_ONLY_AGENT_CLI_DIR}/${name}`
  )
}

export async function resolveGuestNativeAgentCommandAsync(
  name: string,
  options: AsyncResolveCommandOptions = {},
  mounts?: readonly string[]
): Promise<string> {
  return (
    (await resolveGuestNativeProgramAsync(name, options, mounts)) ??
    `${WINDOWS_ONLY_AGENT_CLI_DIR}/${name}`
  )
}

/** The user's own install wins; Orca's copy serves hosts that have none (and precedes desktop-app fallbacks). */
function orUseManagedCopy(
  agent: ManagedAgentCliId,
  resolved: string,
  pathEnv?: string | null,
  platform?: NodeJS.Platform
): string {
  return isAbsolute(resolved) &&
    !resolved.startsWith(WINDOWS_ONLY_AGENT_CLI_DIR) &&
    !(agent === 'codex' && isCodexAppFallback(resolved, pathEnv, platform))
    ? resolved
    : (managedAgentCommand(agent) ?? resolved)
}

export function resolveCodexCommand(options: ResolveCommandOptions = {}): string {
  const resolvedOptions = withDefaultWindowsDiscoveryPath(options)
  return orUseManagedCopy(
    'codex',
    resolveGuestNativeAgentCommand('codex', resolvedOptions),
    resolvedOptions.pathEnv,
    resolvedOptions.platform
  )
}

export async function resolveCodexCommandAsync(
  options: AsyncResolveCommandOptions = {}
): Promise<string> {
  const resolvedOptions = withDefaultWindowsDiscoveryPath(options)
  return orUseManagedCopy(
    'codex',
    await resolveGuestNativeAgentCommandAsync('codex', resolvedOptions),
    resolvedOptions.pathEnv,
    resolvedOptions.platform
  )
}

/** Per-spawn lookup off the event loop across all platforms. */
export async function resolveCodexCommandForSpawn(): Promise<string> {
  return resolveCodexCommandAsync()
}

/** Async on every platform, for work that must not block the Electron main thread. */
export async function resolveCodexCommandForDelete(): Promise<string> {
  const mounts = await readGuestWindowsDriveMountsAsync()
  const lookupOptions = withDefaultWindowsDiscoveryPath({})
  const resolved =
    mounts.length > 0
      ? await resolveGuestNativeProgramAsync('codex', lookupOptions, mounts)
      : await resolveCliCommandAsync('codex', lookupOptions)
  return orUseManagedCopy('codex', resolved ?? `${WINDOWS_ONLY_AGENT_CLI_DIR}/codex`)
}

function* findPosixCommand(name: string, dirs: string[]): CliFsReads<string | null> {
  // execvp keeps whitespace and walks symlinks before "..". A normalized path can run a different CLI.
  for (const dir of dirs) {
    if (!dir) {
      continue
    }
    const path = `${dir}/${name}`
    if (yield { kind: 'runnable', platform: process.platform, path }) {
      return dir.split('/').includes('..') ? path : resolve(path)
    }
  }
  return null
}

function* findOpenCodeCommand(name: string): CliFsReads<string | null> {
  if (process.platform === 'win32') {
    const hit = yield* findCliCommand(name, withDefaultWindowsDiscoveryPath({}))
    return hit && resolve(hit)
  }
  // Keep padded absolute installs in discovery order, but prefer the literal folder.
  const dirs = (process.env.PATH ?? process.env.Path ?? '').split(':').flatMap((dir) => {
    const trimmed = dir.trim()
    return dir !== trimmed && isAbsolute(trimmed) ? [dir, trimmed] : [dir]
  })
  return (yield* findPosixCommand(name, dirs)) ?? (yield* findCliCommand(name, { pathEnv: '' }))
}

/** Async guest-native OpenCode 2 CLI lookup; prefers `opencode2` when installed alongside v1 `opencode`. */
export async function resolveOpenCodeCommandForDelete(): Promise<string> {
  const mounts = await readGuestWindowsDriveMountsAsync()
  const allowed = mounts.length
    ? (path: string) => !isUnderWindowsDriveMount(resolve(path), mounts)
    : undefined
  const lookup = (name: string) => runCliFsReadsAsync(findOpenCodeCommand(name), {}, allowed)
  const opencode2 = await lookup('opencode2')
  if (opencode2) {
    return opencode2
  }
  const opencode = await lookup('opencode')
  if (opencode) {
    // A 1.x `opencode` cannot delete 2.x sessions, so Orca's copy is used then.
    const useManagedCopy =
      installedManagedAgentCommand('opencode2') !== null &&
      (await probeOpenCodeCliVersion({ executablePath: opencode, env: process.env })).pluginApi ===
        'v1'
    if (!useManagedCopy) {
      return opencode
    }
  }
  const managed = managedAgentCommand('opencode2')
  if (managed || !allowed) {
    return managed ?? 'opencode'
  }
  // Empty entries search "." only on the last-resort PATH lookup, after the managed copy.
  const fallback = process.env.PATH === undefined ? ['/bin', '/usr/bin'] : ['.']
  if (process.env.PATH === undefined || process.env.PATH.split(':').includes('')) {
    const hit = await runCliFsReadsAsync(findPosixCommand('opencode', fallback), {}, allowed)
    if (hit) {
      return hit
    }
  }
  return `${WINDOWS_ONLY_AGENT_CLI_DIR}/opencode`
}

export function resolveClaudeCommand(options: ResolveCommandOptions = {}): string {
  return orUseManagedCopy(
    'claude',
    resolveGuestNativeAgentCommand('claude', withDefaultWindowsDiscoveryPath(options))
  )
}

export async function resolveClaudeCommandAsync(
  options: ResolveCommandOptions = {}
): Promise<string> {
  return orUseManagedCopy(
    'claude',
    await resolveGuestNativeAgentCommandAsync('claude', withDefaultWindowsDiscoveryPath(options))
  )
}
