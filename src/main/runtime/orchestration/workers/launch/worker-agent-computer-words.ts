// What a worker's agent lacks on the computer that runs it, named as this Orca calls that computer:
// a paired server's name for its workers, "this computer" for this Orca's own.
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { agentSessionSignInCommand } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'

export const THIS_COMPUTER = 'this computer'

function agentName(agent: TuiAgent): string {
  return TUI_AGENT_DISPLAY_NAMES[agent] ?? agent
}

export function workerAgentNotInstalledMessage(agent: TuiAgent, computer: string): string {
  const name = agentName(agent)
  return `${name} isn't installed on ${computer}, so no worker was started there. Install ${name} on ${computer}, or start the worker with another --agent.`
}

/** Null for a value that names no agent Orca launches. */
export function workerAgentSignInMessage(agent: unknown, computer: string): string | null {
  if (!isTuiAgent(agent)) {
    return null
  }
  // Signed in from another computer, so a browser login's localhost redirect would land on the wrong one.
  const login = agentSessionSignInCommand(agent, { remote: true })
  return `${agentName(agent)} on ${computer} isn't signed in${login ? `: run \`${login}\` there` : ''}.`
}

/** Where a start Orca stopped ran. The reason only when the failure itself gave one: host state
 *  read around it (load, other starts, a keychain once reachable) never proves why it failed. */
export function workerStartStoppedWhere(computer: string, reasonGiven: boolean): string {
  return `It was starting on ${computer}.${reasonGiven ? '' : " Orca could not tell why it didn't finish."}`
}

function reportFacts(payload: string | null): Record<string, unknown> | null {
  try {
    const facts: unknown = payload ? JSON.parse(payload) : null
    return typeof facts === 'object' && facts !== null && !Array.isArray(facts)
      ? { ...facts }
      : null
  } catch {
    return null
  }
}

/** A worker report's sign-in line, from the facts its payload carries; null for any other report. */
export function workerReportSignInMessage(payload: string | null, computer: string): string | null {
  const facts = reportFacts(payload)
  return facts?.failureKind === 'notSignedIn'
    ? workerAgentSignInMessage(facts.agent, computer)
    : null
}

/** A paired server's start-stopped report, naming that server as this Orca calls it: the server
 *  could only name itself. Any other report is returned as it came. */
export function workerReportStartStoppedOn(
  report: { body: string; payload: string | null },
  computer: string
): { body: string; payload: string | null } {
  const facts = reportFacts(report.payload)
  if (facts?.failureKind !== 'hostStopped') {
    return report
  }
  const own = typeof facts.computer === 'string' ? `It was starting on ${facts.computer}.` : null
  const named = `It was starting on ${computer}.`
  // A function replacement: a server name is taken literally, never as a `$` pattern.
  const body =
    own && report.body.includes(own)
      ? report.body.replace(own, () => named)
      : `${workerStartStoppedWhere(computer, typeof facts.detail === 'string')}\n${report.body}`
  return { body, payload: JSON.stringify({ ...facts, computer }) }
}
