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
  normalizePathEntry,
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
import { isAbsolute, join, resolve } from 'node:path'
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
    // Only the ordinary opencode command has ever trusted a relative PATH installation.
    if (!dir || (name === 'opencode2' && !isAbsolute(dir))) {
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
    // Explicit programs bypass process-host's exclusion of relative Windows PATH entries.
    const pathEnv = readWindowsDiscoveryPath(process.env)
      ?.split(';')
      .filter((dir) => isAbsolute(normalizePathEntry('win32', dir)))
      .join(';')
    return yield* findCliCommand(name, { pathEnv: pathEnv ?? '', installDirAllowed: isAbsolute })
  }
  const path = process.env.PATH ?? process.env.Path
  const entries = path?.split(':') ?? []
  const managed = installedManagedAgentCommand('opencode2')
  // Discovery returned a bare name for '.', './' and other entries collapsing to cwd.
  const dirs = managed ? entries.filter((dir) => join(dir, name) !== name) : entries
  // An empty entry searches cwd only when ordinary discovery would have spawned a bare name.
  if (name === 'opencode' && dirs.includes('') && !managed) {
    const discovered = yield* findCliCommand(name, { pathEnv: path })
    // The ordinary lookup also returns the bare name for a hit under '.'.
    if (!discovered || discovered === name) {
      return yield* findPosixCommand(
        name,
        dirs.map((dir) => dir || '.')
      )
    }
  }
  const hit = yield* findPosixCommand(name, dirs)
  if (hit) {
    return hit
  }
  // Legacy discovery trimmed padded entries. Honor them last, without introducing an implicit cwd.
  const padded = dirs
    .filter((dir) => dir !== dir.trim())
    .map((dir) => dir.trim())
    .filter((dir) => join(dir, name) !== name)
  return (
    (yield* findPosixCommand(name, padded)) ??
    (yield* findCliCommand(name, { pathEnv: '', installDirAllowed: isAbsolute }))
  )
}

/** Async guest-native OpenCode 2 CLI lookup; prefers `opencode2` when installed alongside v1 `opencode`. */
export async function resolveOpenCodeCommandForDelete(): Promise<string | null> {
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
  if (managed || process.platform === 'win32') {
    return managed ?? 'opencode'
  }
  if (process.env.PATH === undefined) {
    const defaults = findPosixCommand(
      'opencode',
      process.platform === 'darwin' ? ['/usr/bin', '/bin'] : ['/bin', '/usr/bin']
    )
    return runCliFsReadsAsync(defaults, {}, allowed)
  }
  // Retrying a bare name would let execvp search cwd via an empty PATH entry.
  return null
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
