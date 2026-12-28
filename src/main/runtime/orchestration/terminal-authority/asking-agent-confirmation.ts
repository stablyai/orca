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
  /** The hash of the launch token main holds for the PTY's current process, or null. */
  heldLaunchTokenHash: (ptyId: string) => string | null
}

/**
 * The terminal handle of the agent `identity` proved, or null. A shell outlives its agent, so the launch, not the
 * process, tells them apart: as the agent's own commands prove it, or as a local reattach re-holds it from the daemon.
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
  // Its terminal process still runs, so it is not proved gone here; delivery and a once-a-minute watch
  // (watchEndedProcessAskers) read the process table for the agent itself, which alone can read the answer.
  if (identity.launchTokenHash.startsWith(AGENT_PROCESS_MARK_PREFIX)) {
    return handle
  }
  if (
    terminal.hostScope.kind === 'local' &&
    terminal.launchTokenHash === null &&
    read.heldLaunchTokenHash(terminal.ptyId) === identity.launchTokenHash
  ) {
    return handle
  }
  const proved = proveTerminalLaunch(read, terminal, identity.launchTokenHash, paneKey, {
    currentRuntimeLaunchSufficient: true
  })
  return proved === terminal.paneKey ? handle : null
}
