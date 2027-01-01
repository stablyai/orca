import { access } from 'node:fs/promises'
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

/** Whether starting `command` could still reach a program where no lookup finds one, so the start
 *  itself answers. POSIX entries are read as the system reads them: relative, empty, through a
 *  symlink, or holding a file that cannot run. */
export async function startFindsAccountCommand(
  agent: AccountAgent,
  command: string,
  signal?: AbortSignal
): Promise<boolean> {
  if (command !== agent) {
    return false
  }
  const path = process.env.PATH ?? process.env.Path
  if (process.platform === 'win32') {
    for (const name of [agent, `${agent}.ps1`, `${agent}.com`]) {
      if (!(await bareCommandAbsentFromSpawnPath(name, path, process.cwd(), signal))) {
        return true
      }
    }
    return false
  }
  for (const directory of path?.split(':') ?? []) {
    const found = await access(`${directory || '.'}/${agent}`).then(
      () => true,
      () => false
    )
    if (found) {
      return true
    }
  }
  return false
}
