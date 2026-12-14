// Orca's own copies of agent CLIs, for hosts without the user's own; the user's install always wins.

import { basename, delimiter, dirname } from 'node:path'
import type { ManagedAgentCli } from '../node-runtime/managed-runtime-release'
import {
  CLAUDE_MANAGED_RUNTIME,
  claudeManagedExecutable,
  claudeManagedPlatform
} from '../claude/managed-runtime/claude-managed-runtime'
import {
  CODEX_MANAGED_RUNTIME,
  codexManagedExecutable,
  codexManagedTarget
} from '../codex/managed-runtime/codex-managed-runtime'
import { acpRegistryManagedRuntime } from '../acp/registry/acp-registry-managed-runtime'
import { COPILOT_MANAGED_CLI } from '../copilot/copilot-managed-runtime'
import { GROK_MANAGED_CLI } from '../grok/grok-managed-runtime'
import { KIMI_MANAGED_CLI } from '../kimi/kimi-managed-runtime'
import { OMP_MANAGED_CLI } from '../omp/omp-managed-runtime'
import {
  cursorMinimumVersion,
  OPENCODE2_MINIMUM_VERSIONS,
  OPENCODE_MINIMUM_VERSIONS
} from '../acp/launch/acp-minimum-versions'
import { readInheritedPath } from '../ipc/pty/host-env/path'
import { resolvePathEnvKey } from '../pty/environment/windows-path-segment-merge'
import {
  findCodexAppBinDirectory,
  normalizePathDir,
  peekCachedCodexAppBinDirectory,
  peekFreshCodexAppBinDirectory
} from '../../shared/shell/command-resolution/codex-app-launcher'
import { isRunnableCommandAsync } from '../../shared/shell/command-resolution/cli-fs-reads'
import {
  getExecutableNames,
  normalizePathEntry
} from '../../shared/shell/command-resolution/node-cli-command-resolution'
import { joinPackageSubpath } from '../../shared/shell/command-resolution/windows-codex-msix-parsing'

// Hermes ships only as a git checkout its installer builds with uv, and Google's installer keeps
// agy current itself, so both stay the user's own install.
export const MANAGED_AGENT_CLI_IDS = [
  'claude',
  'codex',
  'opencode',
  'opencode2',
  'cursor',
  'copilot',
  'grok',
  'kimi',
  'omp'
] as const
export type ManagedAgentCliId = (typeof MANAGED_AGENT_CLI_IDS)[number]

const openCodeBinary = (platform: NodeJS.Platform): string =>
  platform === 'win32' ? 'opencode.exe' : 'opencode'

const MANAGED_AGENT_CLIS: Record<ManagedAgentCliId, ManagedAgentCli> = {
  claude: {
    runtime: CLAUDE_MANAGED_RUNTIME,
    available: () => claudeManagedPlatform() !== null,
    executable: claudeManagedExecutable
  },
  codex: {
    runtime: CODEX_MANAGED_RUNTIME,
    available: () => codexManagedTarget() !== null,
    executable: codexManagedExecutable
  },
  opencode: acpRegistryManagedRuntime({
    label: 'OpenCode',
    agent: 'opencode',
    registryId: 'opencode',
    command: openCodeBinary,
    minimumVersions: OPENCODE_MINIMUM_VERSIONS
  }),
  // The 2.x listing ships the `opencode` binary; `opencode2` is the name its own installer adds.
  opencode2: acpRegistryManagedRuntime({
    label: 'OpenCode 2',
    agent: 'opencode2',
    registryId: 'opencode-v2',
    command: openCodeBinary,
    minimumVersions: OPENCODE2_MINIMUM_VERSIONS,
    alias: (platform) => (platform === 'win32' ? 'opencode2.exe' : 'opencode2')
  }),
  cursor: acpRegistryManagedRuntime({
    label: 'Cursor',
    agent: 'cursor',
    registryId: 'cursor',
    command: (platform) =>
      platform === 'win32' ? 'dist-package/cursor-agent.cmd' : 'dist-package/cursor-agent',
    minimumVersions: cursorMinimumVersion
  }),
  copilot: COPILOT_MANAGED_CLI,
  grok: GROK_MANAGED_CLI,
  kimi: KIMI_MANAGED_CLI,
  omp: OMP_MANAGED_CLI
}

export function isManagedAgentCli(agent: string): agent is ManagedAgentCliId {
  return Object.hasOwn(MANAGED_AGENT_CLIS, agent)
}

export function managedAgentCli(agent: ManagedAgentCliId): ManagedAgentCli {
  return MANAGED_AGENT_CLIS[agent]
}

const installedFolders = new Map<ManagedAgentCliId, string>()

/** The installation reports each release it reads from disk, so lookups here never touch the disk. */
export function rememberManagedAgentRelease(agent: ManagedAgentCliId, folder: string | null): void {
  if (folder) {
    installedFolders.set(agent, folder)
  } else {
    installedFolders.delete(agent)
  }
}

const launchReleases = Promise.withResolvers<void>()
let launchReleasesRecorded = false

/** Launch reclaim has recorded every installed release, so lookups here are complete from now on. */
export function noteLaunchReleasesRecorded(): void {
  launchReleasesRecorded = true
  launchReleases.resolve()
}

/** Settles once launch reclaim records every release; null once it has. */
export function launchReleasesPending(): Promise<void> | null {
  return launchReleasesRecorded ? null : launchReleases.promise
}

/** Orca's copy of `agent` for a launch when the user has none; null without one. */
export function managedAgentCommandFor(agent: string): string | null {
  return isManagedAgentCli(agent) ? managedAgentCommand(agent) : null
}

/** Orca's installed copy of `agent`, read without counting as use. */
export function installedManagedAgentCommand(agent: ManagedAgentCliId): string | null {
  const folder = installedFolders.get(agent)
  return folder ? MANAGED_AGENT_CLIS[agent].executable(folder) : null
}

/** The version of Orca's installed copy of `agent`; each release folder is named for it. */
export function installedManagedAgentVersion(agent: ManagedAgentCliId): string | null {
  const folder = installedFolders.get(agent)
  return folder ? basename(folder) : null
}

/** Orca's installed copy of `agent` on this host, used only when the user has none of their own. */
export function managedAgentCommand(agent: ManagedAgentCliId): string | null {
  const folder = installedFolders.get(agent)
  if (!folder) {
    return null
  }
  managedUseListener?.(agent)
  return MANAGED_AGENT_CLIS[agent].executable(folder)
}

let managedUseListener: ((agent: ManagedAgentCliId) => void) | null = null

/** Told each time a launch resolves to Orca's copy, so updates follow real use instead of a timer. */
export function onManagedAgentUse(listener: (agent: ManagedAgentCliId) => void): void {
  managedUseListener = listener
}

async function hasCommandOnPathAsync(
  commandName: string,
  pathEntries: readonly string[],
  platform: NodeJS.Platform
): Promise<boolean> {
  const names = getExecutableNames(platform, commandName)
  for (const rawEntry of pathEntries) {
    const dir = normalizePathEntry(platform, rawEntry.trim())
    if (!dir) {
      continue
    }
    for (const name of names) {
      if (await isRunnableCommandAsync(platform, joinPackageSubpath(dir, name))) {
        return true
      }
    }
  }
  return false
}

type AppendAgentFallbackDirsOptions = {
  includeCodexAppFallback?: boolean
  /** Probe the host for a bundled Codex desktop app if `codex` is absent from PATH. */
  discoverCodexAppFallback?: boolean
}

/** Last on PATH, so sign-in commands and CLI tabs reach fallback launchers without shadowing existing CLIs. */
export async function appendAgentFallbackDirsToChildPath(
  env: Record<string, string>,
  platform: NodeJS.Platform = process.platform,
  options: AppendAgentFallbackDirsOptions = {}
): Promise<void> {
  delete env.ORCA_MANAGED_AGENT_PATH
  const separator = platform === 'win32' ? ';' : delimiter
  let inheritedEntries: string[] | null = null
  const getInheritedEntries = (): string[] =>
    (inheritedEntries ??= readInheritedPath(env, platform).split(separator).filter(Boolean))

  let codexAppBin: string | null = null
  if (
    options.includeCodexAppFallback !== false &&
    (platform === 'darwin' || platform === 'win32') &&
    !installedFolders.has('codex')
  ) {
    const rawHome = platform === 'win32' ? (env.USERPROFILE ?? env.HOME) : env.HOME
    const homePath = rawHome?.trim() || undefined
    if (options.discoverCodexAppFallback === true) {
      const cached = peekFreshCodexAppBinDirectory(platform, homePath)
      if (cached !== undefined) {
        codexAppBin = cached
      } else if (!(await hasCommandOnPathAsync('codex', getInheritedEntries(), platform))) {
        codexAppBin = await findCodexAppBinDirectory(platform, homePath).catch(() => null)
      }
    } else {
      codexAppBin = peekCachedCodexAppBinDirectory(platform, homePath)
    }
  }
  // Recollect after discovery so a managed Codex install that finished mid-await still takes precedence.
  const folders = MANAGED_AGENT_CLI_IDS.flatMap((agent) => {
    const folder = installedFolders.get(agent)
    return folder ? [dirname(MANAGED_AGENT_CLIS[agent].executable(folder))] : []
  })
  if (codexAppBin && !installedFolders.has('codex')) {
    folders.push(codexAppBin)
  }
  if (folders.length === 0) {
    return
  }
  const key = resolvePathEnvKey(env, platform)
  const entries = getInheritedEntries()
  const existingKeys = new Set(entries.map((entry) => normalizePathDir(entry, platform)))
  const missing = folders.filter((folder) => !existingKeys.has(normalizePathDir(folder, platform)))
  if (missing.length > 0) {
    env[key] = [...entries, ...missing].join(separator)
  }
  // Startup files re-add these fallbacks after a login profile rebuilds PATH.
  env.ORCA_MANAGED_AGENT_PATH = folders.join(separator)
}
