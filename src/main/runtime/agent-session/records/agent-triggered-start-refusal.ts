import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { readConfirmedRunningWslDistros } from '../../../wsl/discovery/wsl-background-distro-gate'
import { readBackgroundStartHold } from './agent-session-background-start-hold'

/** Why an agent's message must not reach this chat now, for that agent to read; null when it may. */
export async function agentTriggeredStartRefusal(
  host: Pick<StructuredAgentSessionHost, 'deps'>,
  sessionId: string
): Promise<string | null> {
  const read = () => readBackgroundStartHold(host.deps, sessionId, 'agent-triggered-start')
  let hold = await read()
  if (hold && hold.state !== 'offline') {
    // The user may have started it since the last list, which is what this refusal asks for.
    await readConfirmedRunningWslDistros({
      startedAfter: performance.now(),
      bypassFailureBackoff: true
    })
    hold = await read()
  }
  if (!hold) {
    return null
  }
  const where = hold.distro ? `the WSL distro ${hold.distro}` : 'a WSL distro'
  if (hold.state === 'offline') {
    return `This chat runs in ${where}, and its project is offline in Orca. Starting the distro does not change that; tell the user.`
  }
  const why = hold.state === 'stopped' ? 'is not running' : 'Orca cannot confirm is running'
  return `This chat runs in ${where}, which ${why}. Orca does not start a distro for agents. Ask the user to start it, then try again.`
}
