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
import { resolveAgainAfterRefreshOnMissingProgram } from '../../native-chat/agent-launch/structured-agent-command-resolution'
import { refreshHostAgentBaseEnvironmentAfterMiss } from '../../runtime/agent-session/environment/structured-agent-shell-environment'
import {
  isUnderWindowsDriveMount,
  readGuestWindowsDriveMountsAsync
} from '../../wsl/filesystem/wsl-guest-windows-drive-path'

type AccountAgent = 'claude' | 'codex'
type Environment = Record<string, string>

export async function findAccountProgram(
  agent: AccountAgent,
  initial: Environment | null,
  read: () => Promise<Environment>,
  refresh: boolean,
  signal?: AbortSignal
): Promise<string | null> {
  let env = initial
  const result = await resolveAgainAfterRefreshOnMissingProgram(
    async () => ({ command: (env && (await findHostProgram(agent, env, []))) ?? agent }),
    refresh
      ? async (askedAt) => {
          await refreshHostAgentBaseEnvironmentAfterMiss(askedAt)
          signal?.throwIfAborted()
          env = await read().catch(() => null)
        }
      : undefined,
    { env: () => env ?? undefined, signal }
  )
  return result.command === agent ? null : result.command
}

/** Only after stock sign-in missed. A configured path must stand alone, with no wrapper arguments. */
export async function recoverAccountCommand(
  agent: AccountAgent,
  initial: Environment | null,
  read: () => Promise<Environment>,
  configured: string | undefined,
  signal?: AbortSignal
): Promise<string> {
  const pending = launchReleasesPending()
  if (pending) {
    await waitForPromiseWithSignal(pending, signal)
  }
  const managed = managedAgentCommand(agent)
  if (managed) {
    return managed
  }
  const found = await findAccountProgram(agent, initial, read, true, signal)
  if (found || !configured) {
    return found ?? agent
  }
  const plan = structuredAgentCommandPlan(configured, process.platform)
  if (
    !plan ||
    plan.prefixArgs.length ||
    !isAbsolute(expandLeadingHome(plan.program, process.platform))
  ) {
    return agent
  }
  const path = await resolveExecutableCommandAsync(plan.program, { signal })
  return path &&
    isSpawnableCommand(process.platform, path) &&
    !isUnderWindowsDriveMount(path, await readGuestWindowsDriveMountsAsync())
    ? path
    : agent
}
