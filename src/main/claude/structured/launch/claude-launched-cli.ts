import { join } from 'node:path'
import { compareAppVersions } from '#shared/app-lifecycle/identity/app-version'
import { isPathInsideOrEqual } from '#shared/file-access/cross-platform-path'
import { knownCliVersion } from '../../../agent-cli-update/agent-cli-installed-version'
import { installedManagedAgentVersion } from '../../../managed-agent-cli/managed-agent-cli-registry'
import { fileIdentity } from '../../../native-chat/agent-model-catalog/agent-command-paths'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { keptClaudeAgentRelay } from '../../relay/claude-kept-agent-connection'
import type { ClaudeSession } from '../claude-structured-session-state'
import type { ClaudeStructuredLaunch } from './claude-structured-launch-types'

export type ClaudeLaunchedCli = {
  command: string
  /** Orca's own copy, which updates by itself. */
  managed: boolean
}

export function claudeLaunchedCli(
  launch: Pick<ClaudeStructuredLaunch, 'pathToClaudeCodeExecutable'>
): ClaudeLaunchedCli {
  const command = launch.pathToClaudeCodeExecutable
  return {
    command,
    managed: isPathInsideOrEqual(join(getProfileUserDataPath(), 'agent-runtimes'), command)
  }
}

/** The version last read from the installed program; starts nothing. */
async function installedVersion({ command, managed }: ClaudeLaunchedCli): Promise<string | null> {
  if (managed) {
    return installedManagedAgentVersion('claude')
  }
  const file = await fileIdentity(command)
  return knownCliVersion(command, file && JSON.stringify(file))
}

/** Replaces a Claude that refused a model for its version once a newer one is installed. Only then:
 *  a version manager can pin a folder to an older Claude, which a restart would never change. */
export function claudeCliUpgradeRestart(
  sessions: ReadonlyMap<string, ClaudeSession>
): NonNullable<StructuredAgentSessionAdapter['requiresCliUpgradeRestart']> {
  return async (sessionId, fence, owesWork) => {
    const session = sessions.get(sessionId)
    const running = session?.translator?.cliVersion
    const cli = session?.translator?.launchedCli?.()
    if (!session?.translator?.refusedForVersion || session.fence !== fence || !running || !cli) {
      return false
    }
    const installed = await installedVersion(cli)
    if (!installed || compareAppVersions(running, installed) >= 0) {
      return false
    }
    const relay = keptClaudeAgentRelay(session.connection)
    if (!relay) {
      return !(await owesWork())
    }
    // A kept agent's replay must be saved before it goes, as for changed tools.
    const outgrown = await relay.launchOutgrown(true, owesWork)
    return outgrown === 'pending' ? outgrown : outgrown !== false
  }
}
