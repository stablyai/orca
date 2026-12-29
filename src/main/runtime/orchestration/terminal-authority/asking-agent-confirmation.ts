import type { AskerProcess } from '../db/owner-messages/owner-message-rows'
import type { OrchestrationCompatibilityTerminalAuthority } from './orchestration-compatibility-authority'
import { proveTerminalLaunch, type TerminalLaunchProofReaders } from './terminal-launch-proof'

export type AskingAgentIdentity = {
  processIncarnation: string
  launchTokenHash: string | null
  process?: AskerProcess | null
}

type AskingAgentReaders = TerminalLaunchProofReaders & {
  handleForPane: (paneKey: string) => string | null
  terminalOf: (handle: string) => OrchestrationCompatibilityTerminalAuthority | null
  heldLaunchTokenHash: (ptyId: string) => string | null
}

/** The terminal handle of the agent `identity` proved, or null; an agent known by its process alone is
 *  checked against the process table by its caller. */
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
    return identity.process ? handle : null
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
