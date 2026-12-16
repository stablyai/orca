// The user's own agent CLI on this host, as a new chat finds it; never Orca's copy.

import { readFile, readlink, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { basename, delimiter, dirname, isAbsolute, join, win32 } from 'node:path'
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
  /** npm's or bun's own link to the installed file, when `program` reaches it through the user's link. */
  packageManagerLink?: string
  env: Record<string, string>
  /** The command name the user types. */
  command: string
  /** Read as a chat's version check reads it. */
  version: { prefixArgs: readonly string[]; env: Record<string, string> }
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

// Where npm and bun keep global packages, from the bin folder they link commands into.
const GLOBAL_PACKAGES = ['../lib/node_modules', '../install/global/node_modules']
// A Homebrew keg or Nix package can hold an npm prefix of its own, which npm doesn't update.
const PACKAGED_PREFIX = /[/\\](?:Cellar|Caskroom|(?:nix|gnu)[/\\]store)[/\\]/

// Named by its real folder, so a linked folder (Homebrew's opt/) can't hide where the target is.
async function linkTarget(link: string): Promise<string> {
  const named = await readlink(link)
  // Not path.resolve: it drops `folder/..` as text, which is wrong when the folder is itself a link.
  const target = isAbsolute(named) ? named : `${await realpath(dirname(link))}/${named}`
  return join(await realpath(dirname(target)), basename(target))
}

function isPackageManagerLink(link: string, realPath: string): boolean {
  return (
    !PACKAGED_PREFIX.test(link) &&
    GLOBAL_PACKAGES.some((dir) => isPathInsideOrEqual(join(dirname(link), dir), realPath))
  )
}

// ~/.local/bin/omp -> <prefix>/bin/omp -> the installed file: the last link is npm's or bun's own.
async function packageManagerLink(program: string, realPath: string): Promise<string | undefined> {
  if (!/[/\\]node_modules[/\\]/.test(realPath)) {
    return undefined
  }
  try {
    let link = program
    for (let hops = 0; hops < 8; hops++) {
      const target = await linkTarget(link)
      if (target === realPath) {
        return link !== program && isPackageManagerLink(link, realPath) ? link : undefined
      }
      link = target
    }
  } catch {
    // Not a chain of links (a script, a Windows shim): it starts as found.
  }
  return undefined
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
    isPathInsideOrEqual(join(getProfileUserDataPath(), 'agent-runtimes'), realPath)
  ) {
    return null
  }
  const link = await packageManagerLink(program, realPath)
  return {
    program,
    realPath,
    ...(link ? { packageManagerLink: link } : {}),
    env,
    command,
    version: { prefixArgs: spec?.versionArgs ?? [], env: { ...env, ...spec?.env } }
  }
}
