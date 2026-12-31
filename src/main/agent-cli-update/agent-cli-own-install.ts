// The user's own agent CLI on this host, as a new chat finds it; never Orca's copy.

import { access, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, delimiter, isAbsolute, join, win32 } from 'node:path'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import {
  getTuiAgentDetectCommands,
  TUI_AGENT_CONFIG
} from '#shared/agent-launch/catalog/tui-agent-config'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { packagedCommandFile } from '../../shared/shell/command-resolution/packaged-command-file'
import { isCodexAppFallback } from '../../shared/shell/command-resolution/codex-app-launcher'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { installedManagedAgentCommand } from '../managed-agent-cli/managed-agent-cli-registry'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../runtime/agent-session/launch/structured-agent-launch-support'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { acpLaunchSpecFor } from '../agent-acp/acp-launch-registry'
import { readWindowsDiscoveryPath } from '../pty/environment/windows-app-path'
import { agentCliPackageManager, type AgentCliPackageManager } from './agent-cli-package-manager'
import { systemPackageFor } from './agent-cli-system-package'
import { nixConfigurationPackage } from './agent-cli-nix-configuration'
import {
  isMiseBinary,
  isMiseShim,
  miseShimTarget,
  miseToolFor,
  type MiseTool
} from './agent-cli-mise-tool'
import { voltaShim } from './agent-cli-volta-package'

export type AgentCliUpdateSettings = LaunchEnvironmentSettings &
  Partial<
    Pick<
      GlobalSettings,
      'agentCmdOverrides' | 'disabledTuiAgents' | 'checkAgentCliUpdates' | 'agentCliUpdateMode'
    >
  >

/** What its package manager says of an install: its version, the one on offer, and the upgrade. */
export type ManagedPackage = Omit<MiseTool, 'installedVersion'> & {
  /** Absent when the manager names the command itself, so versions needn't match to prove it. */
  installedVersion?: string
  /** The manager's shim dispatches this command directly, so it always owns the plan and release check. */
  ownsCommand?: true
}

export type OwnAgentCli = {
  program: string
  /** The installed file behind any PATH link, which says how it was installed. */
  realPath: string
  /** The npm or bun that owns it, when its own link leads to it. */
  packageManager?: AgentCliPackageManager
  /** On Windows, the npm prefix that holds both its shim and its package; PATH's npm may use another. */
  windowsNpmPrefix?: string
  env: Record<string, string>
  /** The command name the user types. */
  command: string
  /** Read as a chat's version check reads it. */
  version: { prefixArgs: readonly string[]; env: Record<string, string> }
  /** The folder holding the installed file, when this account can't write to it. */
  unwritableDirectory?: string
  /** Set when mise, Volta, a Nix configuration or a Linux system package manager owns the installed file. */
  managedPackage?: ManagedPackage
}

// A WSL host can't run a Windows-drive copy, so it isn't the user's own install there.
const WINDOWS_DRIVE_MOUNT = /^\/mnt\/[a-z]\//i

function windowsNpmPrefixOf(shim: string | null, realPath: string): string | undefined {
  if (!shim || !/\.cmd$/i.test(shim)) {
    return undefined
  }
  const folder = win32.dirname(shim)
  return /^node_modules\\/i.test(win32.relative(folder, realPath)) ? folder : undefined
}

async function installedFile(
  program: string,
  programRealPath: string | null,
  findMise: () => Promise<string>,
  env: Record<string, string>
): Promise<string | null> {
  if (programRealPath && isMiseShim(program, programRealPath, env)) {
    const target = await miseShimTarget(program, await findMise(), env)
    return target ? packagedCommandFile(target) : programRealPath
  }
  return packagedCommandFile(program, programRealPath)
}

/** Whose copy a running agent is: the user's own, Orca's, or not proven either way. */
export type AgentCliOwner = 'own' | 'orca' | 'unknown'

/** Orca's own copies live in its data folder and update without asking. */
async function isOrcaAgentCopy(realPath: string): Promise<boolean> {
  const root = join(getProfileUserDataPath(), 'agent-runtimes')
  const realRoot = await realpath(root).catch(() => root)
  return isPathInsideOrEqual(root, realPath) || isPathInsideOrEqual(realRoot, realPath)
}

/** Whose copy the program a chat just started is; call it only for a process this launch spawned. */
export async function launchedAgentCliOwner(launch: {
  command: string
  prefixArgs?: readonly string[]
  /** A Command setting may name a wrapper, which has no update of its own. */
  custom?: boolean
}): Promise<AgentCliOwner> {
  const { command } = launch
  if (launch.custom || launch.prefixArgs?.length || !isAbsolute(command)) {
    return 'unknown'
  }
  const file = await packagedCommandFile(command)
  if (!file) {
    return 'unknown'
  }
  if (await isOrcaAgentCopy(file)) {
    return 'orca'
  }
  // A version manager's shim can run another copy in this folder than the one Orca updates.
  return VERSION_MANAGER_BIN.test(command) || SHIM_LAUNCHER.test(file) ? 'unknown' : 'own'
}

export async function findOwnAgentCli(
  agent: AgentCliUpdateAgent,
  settings: AgentCliUpdateSettings
): Promise<OwnAgentCli | null> {
  const spec = acpLaunchSpecFor(agent)
  // A Command setting may name a wrapper, which has no update of its own; chats that ignore it
  // still run the stock CLI.
  if (!spec?.ignoreAgentCommandSetting && hasExplicitTuiLaunchCommand(settings, agent)) {
    return null
  }
  const env = await resolveHostStructuredAgentLaunchEnvironment(agent, settings)
  const homePath = env.HOME ?? env.USERPROFILE
  // ACP chats also search their installers' folders after PATH.
  const commands =
    agent === 'mistral-vibe'
      ? getTuiAgentDetectCommands(TUI_AGENT_CONFIG[agent])
      : [spec?.command ?? agent]
  const pathEnv = [
    readWindowsDiscoveryPath(env) ?? env.PATH ?? env.Path,
    ...(spec?.installDirectories({ env, homePath: homePath ?? homedir() }) ?? [])
  ]
    .filter(Boolean)
    .join(delimiter)
  const effectivePathEnv = pathEnv || null
  let command = commands[0]!
  let program = ''
  for (const candidate of commands) {
    const resolved = await resolveCliCommandAsync(candidate, {
      pathEnv: effectivePathEnv,
      ...(homePath ? { homePath } : {})
    })
    if (isAbsolute(resolved)) {
      command = candidate
      program = resolved
      break
    }
  }
  if (
    !isAbsolute(program) ||
    WINDOWS_DRIVE_MOUNT.test(program) ||
    (agent === 'codex' &&
      isCodexAppFallback(program, effectivePathEnv) &&
      installedManagedAgentCommand('codex') !== null)
  ) {
    return null
  }
  const programRealPath = await realpath(program).catch(() => null)
  let misePath: Promise<string> | undefined
  const findMise = () =>
    (misePath ??=
      programRealPath && isMiseBinary(programRealPath)
        ? Promise.resolve(programRealPath)
        : resolveCliCommandAsync('mise', {
            pathEnv: effectivePathEnv,
            ...(homePath ? { homePath } : {})
          }))
  const volta = await voltaShim(agent, program, programRealPath ?? '', env)
  const realPath =
    (volta && (await packagedCommandFile(volta.target))) ??
    (await installedFile(program, programRealPath, findMise, env))
  if (!realPath || (await isOrcaAgentCopy(realPath))) {
    return null
  }
  const unwritableDirectory = await unwritableInstallDirectory(realPath)
  const managedPackage =
    volta?.managedPackage ??
    (await miseToolFor(realPath, findMise, env)) ??
    (managedElsewhere(realPath)
      ? null
      : ((await nixConfigurationPackage(
          program,
          realPath,
          // The PATH the command was found on, as the lookup falls back to Orca's own.
          effectivePathEnv ??
            readWindowsDiscoveryPath(process.env) ??
            process.env.PATH ??
            process.env.Path ??
            ''
        )) ?? (await systemPackageOf(realPath))))
  const packageManager = await agentCliPackageManager(program, realPath, env)
  const uvTools =
    agent === 'mistral-vibe' && process.platform !== 'win32'
      ? await effectiveUvToolDirectory(env)
      : undefined
  const windowsNpmPrefix = windowsNpmPrefixOf(programRealPath, realPath)
  return {
    program,
    realPath,
    ...(packageManager ? { packageManager } : {}),
    ...(windowsNpmPrefix ? { windowsNpmPrefix } : {}),
    env: uvTools === undefined ? env : { ...env, UV_TOOL_DIR: uvTools },
    command,
    version: { prefixArgs: spec?.versionArgs ?? [], env: { ...env, ...spec?.env } },
    ...(unwritableDirectory ? { unwritableDirectory } : {}),
    ...(managedPackage ? { managedPackage } : {})
  }
}

// Pin the same canonical tools directory for detection and for the uv process.
async function effectiveUvToolDirectory(env: Record<string, string>): Promise<string> {
  const data = env.XDG_DATA_HOME || join(env.HOME || homedir(), '.local', 'share')
  const tools = env.UV_TOOL_DIR || join(data, 'uv', 'tools')
  return isAbsolute(tools) ? realpath(tools).catch(() => '') : ''
}

async function systemPackageOf(realPath: string): Promise<ManagedPackage | null> {
  const found = await systemPackageFor(realPath)
  return found && { ...found, candidateVersion: async () => found.candidateVersion }
}

// A shim its manager has no version for resolves to that manager's own binary.
const SHIM_LAUNCHER = /\/(?:mise|volta-shim)$/
const VERSION_MANAGER_BIN = /[\\/](?:shims|\.?volta[\\/]bin)[\\/]/i

const managedElsewhere = (realPath: string): boolean =>
  /\/(?:Cellar|Caskroom)\//.test(realPath) || SHIM_LAUNCHER.test(realPath)

// Native Claude Code on macOS may run from a signed App Management-protected .app;
// `claude update` adds a sibling bundle and repoints the version link.
const CLAUDE_MACOS_NATIVE_BUNDLE =
  /^(.*\/claude\/versions)\/bundles\/([^/]+)\/claude\.app\/Contents\/MacOS\/claude$/

export function claudeMacBundleVersion(realPath: string): string | undefined {
  const bundle = process.platform === 'darwin' && CLAUDE_MACOS_NATIVE_BUNDLE.exec(realPath)
  if (!bundle || bundle[1] !== join(homedir(), '.local/share/claude/versions')) {
    return undefined
  }
  return /^(\d+\.\d+\.\d+)@[\w.-]+$/.exec(bundle[2])?.[1]
}

function installDirectoriesToCheck(realPath: string, platform: NodeJS.Platform): readonly string[] {
  const claudeVersions =
    platform === 'darwin' ? CLAUDE_MACOS_NATIVE_BUNDLE.exec(realPath)?.[1] : undefined
  return claudeVersions ? [claudeVersions, `${claudeVersions}/bundles`] : [dirname(realPath)]
}

// A self-updater replaces the installed file, which takes write access to its folder. Homebrew
// keeps its own kegs writable only to itself, and Windows ACLs aren't what access() reads.
export async function unwritableInstallDirectory(
  realPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<string | undefined> {
  if (platform === 'win32' || managedElsewhere(realPath)) {
    return undefined
  }
  for (const directory of installDirectoriesToCheck(realPath, platform)) {
    const blocked = await access(directory, constants.W_OK).then(
      () => false,
      (error: NodeJS.ErrnoException) =>
        error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EROFS'
    )
    if (blocked) {
      return directory
    }
  }
  return undefined
}
