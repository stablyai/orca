// The user's own agent CLI on this host, as a new chat finds it; never Orca's copy.

import { access, readFile, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, delimiter, isAbsolute, join, win32 } from 'node:path'
import { parseWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { isCodexAppFallback } from '../../shared/shell/command-resolution/codex-app-launcher'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import { installedManagedAgentCommand } from '../managed-agent-cli/managed-agent-cli-registry'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../runtime/agent-session/launch/structured-agent-launch-support'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'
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
import { readEnvironmentVariable } from '../../shared/shell/launch/environment-overlay'
import { gajaeCodeDistTag } from '../gajae-code/gajae-code-configured-model'
import { latestAgentCliRelease } from './agent-cli-latest-release'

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

// A package manager's .cmd shim names the file it runs; a hand-written wrapper is the installed file itself.
async function packagedFile(
  program: string,
  knownRealPath?: string | null
): Promise<string | null> {
  const realPath =
    knownRealPath !== undefined ? knownRealPath : await realpath(program).catch(() => null)
  if (!realPath || !/\.cmd$/i.test(realPath)) {
    return realPath
  }
  const shim = parseWindowsCmdShim(await readFile(realPath, 'utf8').catch(() => ''))
  if (!shim) {
    return realPath
  }
  return win32.resolve(win32.dirname(realPath), shim.kind === 'node' ? shim.script : shim.target)
}

async function installedFile(
  program: string,
  programRealPath: string | null,
  findMise: () => Promise<string>,
  env: Record<string, string>
): Promise<string | null> {
  if (programRealPath && isMiseShim(program, programRealPath, env)) {
    const target = await miseShimTarget(program, await findMise(), env)
    return target ? packagedFile(target) : programRealPath
  }
  return packagedFile(program, programRealPath)
}

async function gajaeCodeManagedPackage(
  programRealPath: string | null,
  realPath: string,
  env: Record<string, string>,
  packageManager: AgentCliPackageManager | null
): Promise<ManagedPackage | undefined> {
  // Use the outer package owning the shim, not an @gajae-code dependency nested inside it.
  const match =
    /^(.*?)[/\\]node_modules[/\\](gajae-code|@gajae-code[/\\]coding-agent)(?:[/\\]|$)/.exec(
      realPath
    )
  if (!match) {
    return undefined
  }
  let prefixArg = ''
  // Windows npm puts its .cmd shim beside node_modules rather than linking from bin/.
  if (!packageManager) {
    if (!programRealPath || !/\.cmd$/i.test(programRealPath)) {
      return undefined
    }
    const prefix = win32.dirname(win32.normalize(programRealPath))
    if (win32.normalize(match[1]).toLowerCase() !== prefix.toLowerCase()) {
      return undefined
    }
    const appData = readEnvironmentVariable(env, 'APPDATA', 'win32')
    if (
      (!appData || win32.join(appData, 'npm').toLowerCase() !== prefix.toLowerCase()) &&
      !(await access(join(dirname(programRealPath), 'npm.cmd')).then(
        () => true,
        () => false
      ))
    ) {
      return undefined
    }
    // NPM_CONFIG_PREFIX may name another prefix, so name this shim's. cmd and PowerShell expand
    // some characters even inside double quotes; such a prefix gets the manual guidance instead.
    if (/["%$`!]/.test(prefix)) {
      return undefined
    }
    prefixArg = ` --prefix "${prefix}"`
  } else if (packageManager.kind === 'bun') {
    // `bun add -g` installs where BUN_INSTALL points, which may not be the copy PATH selected.
    const globalDir =
      readEnvironmentVariable(env, 'BUN_INSTALL_GLOBAL_DIR') ??
      join(
        readEnvironmentVariable(env, 'BUN_INSTALL') ??
          join(env.HOME ?? env.USERPROFILE ?? homedir(), '.bun'),
        'install',
        'global'
      )
    if ((await realpath(globalDir).catch(() => null)) !== match[1]) {
      return undefined
    }
  }
  const pkg = match[2].replaceAll('\\', '/')
  const tag = await gajaeCodeDistTag(env)
  return {
    ownsCommand: true,
    candidateVersion: () => latestAgentCliRelease({ kind: 'npm', package: pkg, tag }),
    upgradeCommand: `npm install -g${prefixArg} ${pkg}@${tag}`
  }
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
  const command = spec?.command ?? agent
  const pathEnv = [
    env.PATH ?? env.Path,
    ...(spec?.installDirectories({ env, homePath: homePath ?? homedir() }) ?? [])
  ]
    .filter(Boolean)
    .join(delimiter)
  const effectivePathEnv = pathEnv || null
  const program = await resolveCliCommandAsync(command, {
    pathEnv: effectivePathEnv,
    ...(homePath ? { homePath } : {})
  })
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
    (volta && (await packagedFile(volta.target))) ??
    (await installedFile(program, programRealPath, findMise, env))
  // Orca's own copies live in its data folder and update without asking.
  if (
    !realPath ||
    isPathInsideOrEqual(join(getProfileUserDataPath(), 'agent-runtimes'), realPath)
  ) {
    return null
  }
  const unwritableDirectory = await unwritableInstallDirectory(realPath)
  const packageManager = await agentCliPackageManager(program, realPath, env)
  const managedPackage =
    volta?.managedPackage ??
    (await miseToolFor(realPath, findMise, env)) ??
    (managedElsewhere(realPath)
      ? null
      : ((await nixConfigurationPackage(
          program,
          realPath,
          // The PATH the command was found on, as the lookup falls back to Orca's own.
          effectivePathEnv ?? process.env.PATH ?? process.env.Path ?? ''
        )) ??
        (await systemPackageOf(realPath)) ??
        (agent === 'gajae-code'
          ? await gajaeCodeManagedPackage(programRealPath, realPath, env, packageManager)
          : undefined)))
  return {
    program,
    realPath,
    ...(packageManager ? { packageManager } : {}),
    env,
    command,
    version: { prefixArgs: spec?.versionArgs ?? [], env: { ...env, ...spec?.env } },
    ...(unwritableDirectory ? { unwritableDirectory } : {}),
    ...(managedPackage ? { managedPackage } : {})
  }
}

async function systemPackageOf(realPath: string): Promise<ManagedPackage | null> {
  const found = await systemPackageFor(realPath)
  return found && { ...found, candidateVersion: async () => found.candidateVersion }
}

// A shim its manager has no version for resolves to that manager's own binary.
const SHIM_LAUNCHER = /\/(?:mise|volta-shim)$/

const managedElsewhere = (realPath: string): boolean =>
  /\/(?:Cellar|Caskroom)\//.test(realPath) || SHIM_LAUNCHER.test(realPath)

// A self-updater replaces the installed file, which takes write access to its folder. Homebrew
// keeps its own kegs writable only to itself, and Windows ACLs aren't what access() reads.
export async function unwritableInstallDirectory(
  realPath: string,
  platform: NodeJS.Platform = process.platform
): Promise<string | undefined> {
  if (platform === 'win32' || managedElsewhere(realPath)) {
    return undefined
  }
  const directory = dirname(realPath)
  return access(directory, constants.W_OK).then(
    () => undefined,
    (error: NodeJS.ErrnoException) =>
      error.code === 'EACCES' || error.code === 'EPERM' || error.code === 'EROFS'
        ? directory
        : undefined
  )
}
