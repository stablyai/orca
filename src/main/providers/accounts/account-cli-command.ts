import { isAbsolute } from 'node:path'
import { structuredAgentCommandPlan } from '#shared/agent-launch/startup/tui-agent-launch-command-override'
import { resolveExecutableCommandAsync } from '#shared/shell/command-resolution/node-cli-command-async-resolution'
import {
  expandLeadingHome,
  isSpawnableCommand
} from '#shared/shell/command-resolution/node-cli-command-resolution'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import { findHostProgram } from '../../acp/launch/acp-launch-command'
import {
  launchReleasesPending,
  managedAgentCommand
} from '../../managed-agent-cli/managed-agent-cli-registry'
import {
  bareCommandAbsentFromSpawnPath,
  resolveAgainAfterRefreshOnMissingProgram
} from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { refreshHostAgentBaseEnvironmentAfterMiss } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  isUnderWindowsDriveMount,
  readGuestWindowsDriveMountsAsync
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'

type AccountAgent = 'claude' | 'codex'
type Environment = Record<string, string>

/** Only after stock sign-in missed. A configured path must stand alone, with no wrapper arguments. */
export async function recoverAccountCommand(
  agent: AccountAgent,
  initial: Environment | null,
  read: () => Promise<Environment>,
  configured: string | undefined,
  signal?: AbortSignal
): Promise<{ command: string; env: Environment | null } | null> {
  const pending = launchReleasesPending()
  if (pending) {
    await waitForPromiseWithSignal(pending, signal)
  }
  const managed = managedAgentCommand(agent)
  if (managed) {
    return { command: managed, env: initial }
  }
  let env = initial
  const result = await resolveAgainAfterRefreshOnMissingProgram(
    async () => ({ command: (env && (await findHostProgram(agent, env, []))) ?? agent, env }),
    async (askedAt) => {
      await refreshHostAgentBaseEnvironmentAfterMiss(askedAt)
      signal?.throwIfAborted()
      env = await read().catch(() => null)
    },
    { env: (resolved) => resolved.env ?? undefined, signal }
  )
  if (result.command !== agent) {
    return result
  }
  if (!configured) {
    return null
  }
  const plan = structuredAgentCommandPlan(configured, process.platform)
  if (
    !plan ||
    plan.prefixArgs.length ||
    !isAbsolute(expandLeadingHome(plan.program, process.platform))
  ) {
    return null
  }
  const path = await resolveExecutableCommandAsync(plan.program, { signal })
  return path &&
    isSpawnableCommand(process.platform, path) &&
    !isUnderWindowsDriveMount(path, await readGuestWindowsDriveMountsAsync())
    ? { command: path, env: result.env ?? initial }
    : null
}

/** Whether starting `command` would still find the program where no lookup does: a relative or empty
 *  PATH entry, or a .ps1 or .com on Windows. */
export async function startFindsAccountCommand(
  agent: AccountAgent,
  command: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (command !== agent) {
    return false
  }
  const path = process.env.PATH ?? process.env.Path
  let cwd: string
  try {
    cwd = process.cwd()
  } catch {
    // The folder Orca started in is gone, so nothing in it can be found either.
    return false
  }
  for (const name of process.platform === 'win32'
    ? [agent, `${agent}.ps1`, `${agent}.com`]
    : [agent]) {
    if (!(await bareCommandAbsentFromSpawnPath(name, path, cwd, signal))) {
      return true
    }
  }
  return false
}
