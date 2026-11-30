// The user's own agent CLI on this host, as a new chat finds it; never Orca's copy.

import { realpath } from 'node:fs/promises'
import { resolveWindowsCmdShim } from '@orca/process-host/windows-cmd-shim-resolution'
import { homedir } from 'node:os'
import { delimiter, isAbsolute, join } from 'node:path'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import type { AgentCliUpdateAgent } from '../../shared/agent-launch/installation/agent-cli-update'
import { hasExplicitTuiLaunchCommand } from '../../shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveCliCommandAsync } from '../../shared/shell/command-resolution/node-cli-command-async-resolution'
import { isPathInsideOrEqual } from '../../shared/file-access/cross-platform-path'
import {
  resolveHostStructuredAgentLaunchEnvironment,
  type LaunchEnvironmentSettings
} from '../runtime/agent-session/launch/structured-agent-launch-support'
import { getProfileUserDataPath } from '../orca-profiles/profile-storage-paths'
import { acpLaunchSpecFor } from '../acp/launch/acp-launch-registry'

export type AgentCliUpdateSettings = LaunchEnvironmentSettings &
  Partial<Pick<GlobalSettings, 'agentCmdOverrides' | 'disabledTuiAgents' | 'checkAgentCliUpdates'>>

export type OwnAgentCli = {
  program: string
  /** The installed file behind any PATH link, which says how it was installed. */
  realPath: string
  backingPaths?: readonly string[]
  env: Record<string, string>
  /** The command name the user types. */
  command: string
  /** Read as a chat's version check reads it. */
  version: { prefixArgs: readonly string[]; env: Record<string, string> }
}

// A WSL host can't run a Windows-drive copy, so it isn't the user's own install there.
const WINDOWS_DRIVE_MOUNT = /^\/mnt\/[a-z]\//i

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
  const program = await resolveCliCommandAsync(command, {
    pathEnv: pathEnv || null,
    ...(homePath ? { homePath } : {})
  })
  if (!isAbsolute(program) || WINDOWS_DRIVE_MOUNT.test(program)) {
    return null
  }
  const launcher = await realpath(program).catch(() => null)
  const shim =
    process.platform === 'win32' && /\.cmd$/i.test(program)
      ? resolveWindowsCmdShim(program, env)
      : null
  const backingPaths = shim
    ? await Promise.all(
        [shim.program, ...shim.prefixArgs.filter(isAbsolute)].map((path) =>
          realpath(path).catch(() => path)
        )
      )
    : []
  const realPath = backingPaths.at(-1) ?? launcher
  // Orca's own copies live in its data folder and update without asking.
  if (
    !launcher ||
    !realPath ||
    [launcher, ...backingPaths].some((path) =>
      isPathInsideOrEqual(join(getProfileUserDataPath(), 'agent-runtimes'), path)
    )
  ) {
    return null
  }
  return {
    program,
    realPath,
    backingPaths,
    env,
    command,
    version: { prefixArgs: spec?.versionArgs ?? [], env: { ...env, ...spec?.env } }
  }
}
