// What a worker's agent lacks on the computer that runs it, named as this Orca calls that computer:
// a paired server's name for its workers, "this computer" for this Orca's own.
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../shared/agent-launch/catalog/tui-agent-display-names'
import { isTuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent-config'
import type { TuiAgent } from '../../../../../shared/agent-launch/catalog/tui-agent'
import { agentSessionSignInCommand } from '../../../../../shared/agent-session/lifecycle/launch/agent-session-setup-commands'

export const THIS_COMPUTER = 'this computer'

/** A computer's name as plain text on one line, empty when blank. No control or format character (a
 *  line break, a bidi override, a zero-width mark) survives to move or disguise the line naming it. */
export function oneLineComputerName(name: string | null | undefined): string {
  return (name ?? '')
    .replace(/(?!\s)[\p{Cc}\p{Cf}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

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

/** Where a start Orca stopped ran. Never why: host state read around it (load, other starts, a
 *  keychain once reachable) and the agent's own output, shown apart as its details, prove no cause. */
export function workerStartStoppedWhere(computer: string): string {
  return `It was starting on ${computer}, and Orca couldn't tell why.`
}

/** A worker report's facts, read once per report. A paired server's worker can write any of them
 *  with its own `send`, so none of them names a computer. */
export function workerReportFacts(payload: string | null): Record<string, unknown> | null {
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
export function workerReportSignInMessage(
  facts: Record<string, unknown> | null,
  computer: string
): string | null {
  return facts?.failureKind === 'notSignedIn'
    ? workerAgentSignInMessage(facts.agent, computer)
    : null
}

const WHERE = workerStartStoppedWhere('\0')
const WHERE_BEFORE = WHERE.slice(0, WHERE.indexOf('\0'))
const WHERE_AFTER = WHERE.slice(WHERE.indexOf('\0') + 1)

/** The line that follows a report's own header when Orca stopped a start, naming any computer. */
function isStartStoppedWhere(line: string | undefined): boolean {
  return (
    line !== undefined &&
    line.length > WHERE_BEFORE.length + WHERE_AFTER.length &&
    line.startsWith(WHERE_BEFORE) &&
    line.endsWith(WHERE_AFTER)
  )
}

/** A paired server's start-stopped report, naming that server as this Orca calls it: the server
 *  could only name itself. Any other report is returned as it came. */
export function workerReportStartStoppedOn(
  report: { body: string; facts: Record<string, unknown> | null; payload: string | null },
  computer: string
): { body: string; payload: string | null } {
  const { body, facts, payload } = report
  if (facts?.failureKind !== 'hostStopped') {
    return { body, payload }
  }
  // Only the line right after Orca's one-line header, ahead of any agent text: the same words in
  // the error or the agent's details stay theirs. The name comes from this Orca alone, never the
  // payload's `computer` or the line's old name; an older server wrote no line, so it gains one.
  const lines = body.split('\n')
  lines.splice(1, isStartStoppedWhere(lines[1]) ? 1 : 0, workerStartStoppedWhere(computer))
  return { body: lines.join('\n'), payload: JSON.stringify({ ...facts, computer }) }
}
