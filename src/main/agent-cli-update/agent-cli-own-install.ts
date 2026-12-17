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
import { isDoubaoNpmLauncher } from './doubao-npm-launcher'
import { systemPackageFor, type SystemPackage } from './agent-cli-system-package'

export type AgentCliUpdateSettings = LaunchEnvironmentSettings &
  Partial<
    Pick<
      GlobalSettings,
      'agentCmdOverrides' | 'disabledTuiAgents' | 'checkAgentCliUpdates' | 'agentCliUpdateMode'
    >
  >

export type OwnAgentCli = {
  program: string
  /** The installed file behind any PATH link, which says how it was installed. */
  realPath: string
  env: Record<string, string>
  /** The command name the user types. */
  command: string
  /** Read as a chat's version check reads it. */
  version: { prefixArgs: readonly string[]; env: Record<string, string> }
  /** The folder holding the installed file, when this account can't write to it. */
  unwritableDirectory?: string
  /** Set when a Linux system package owns the installed file and its manager offers a version. */
  systemPackage?: SystemPackage
}

// A WSL host can't run a Windows-drive copy, so it isn't the user's own install there.
const WINDOWS_DRIVE_MOUNT = /^\/mnt\/[a-z]\//i

// A package manager's .cmd shim names the file it runs; a hand-written wrapper is the installed file itself.
async function installedFile(program: string): Promise<string | null> {
  const realPath = await realpath(program).catch(() => null)
  if (!realPath || !/\.cmd$/i.test(realPath)) {
    return realPath
  }
  const shim = parseWindowsCmdShim(await readFile(realPath, 'utf8').catch(() => ''))
  if (!shim) {
    return realPath
  }
  return win32.resolve(win32.dirname(realPath), shim.kind === 'node' ? shim.script : shim.target)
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
  const realPath = await installedFile(program)
  // Orca's own copies live in its data folder and update without asking.
  if (
    !realPath ||
    isPathInsideOrEqual(join(getProfileUserDataPath(), 'agent-runtimes'), realPath) ||
    (agent === 'doubao' && !(await isDoubaoNpmLauncher(program, realPath)))
  ) {
    return null
  }
  const unwritableDirectory = await unwritableInstallDirectory(realPath)
  const systemPackage = managedElsewhere(realPath) ? null : await systemPackageFor(realPath)
  return {
    program,
    realPath,
    env,
    command,
    version: { prefixArgs: spec?.versionArgs ?? [], env: { ...env, ...spec?.env } },
    ...(unwritableDirectory ? { unwritableDirectory } : {}),
    ...(systemPackage ? { systemPackage } : {})
  }
}

// A mise or Volta shim on PATH resolves to that manager's own binary; the CLI it runs lives elsewhere.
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
