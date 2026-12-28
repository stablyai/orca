// Whether the agent that proved itself earlier, as verifyOrchestrationCompatibilityCaller admits one, is
// still the one running in its pane: the same process, and the launch it proved.
import type { OrchestrationCompatibilityTerminalAuthority } from './orchestration-compatibility-authority'
import { proveTerminalLaunch, type TerminalLaunchProofReaders } from './terminal-launch-proof'

/** Stands where a launch-token hash would for an agent proved by its own process instead (typed by hand,
 *  or launched before a restart that left its launch unprovable). */
export const AGENT_PROCESS_MARK_PREFIX = 'agent-process:'

/** What an agent proved: its PTY process, and the hash of the launch token that proved its launch, or the
 *  mark of its agent process (null when it proved neither, which no terminal asker is confirmed without). */
export type AskingAgentIdentity = { processIncarnation: string; launchTokenHash: string | null }

type AskingAgentReaders = TerminalLaunchProofReaders & {
  handleForPane: (paneKey: string) => string | null
  terminalOf: (handle: string) => OrchestrationCompatibilityTerminalAuthority | null
}

/**
 * The terminal handle of the agent `identity` proved, or null. A shell that outlives its agent keeps its
 * process, so the process alone cannot tell the agent from the next one started there; the launch can.
 * The launch is judged by the step the agent's own commands pass (`proveTerminalLaunch`), so an asker is
 * answerable exactly when it could still authenticate a command of its own, including after a restart.
 */
export function confirmAskingAgent(
  read: AskingAgentReaders,
  paneKey: string,
  identity: AskingAgentIdentity
): string | null {
  const handle = read.handleForPane(paneKey)
  const terminal = handle ? read.terminalOf(handle) : null
  if (!handle || !terminal || terminal.processIncarnation !== identity.processIncarnation) {
    return null
  }
  if (identity.launchTokenHash === null) {
    return null
  }
  // Its terminal process still runs, so it is not proved gone; delivery reads the process table for the
  // agent itself, and only that agent process can read the answer.
  if (identity.launchTokenHash.startsWith(AGENT_PROCESS_MARK_PREFIX)) {
    return handle
  }
  const proved = proveTerminalLaunch(read, terminal, identity.launchTokenHash, paneKey, {
    currentRuntimeLaunchSufficient: true
  })
  return proved === terminal.paneKey ? handle : null
}
