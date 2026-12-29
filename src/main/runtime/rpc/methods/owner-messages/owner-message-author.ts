// Who wrote an agent's question or note: the agent the host verified, never a name the request carries.
// Accepted: an Orca chat session; an agent Orca launched (its launch token); or, on macOS and Linux, an
// agent typed by hand into an Orca terminal on this computer, when the calling `orca` process runs under
// that agent in front of the pane it names. The process id is the CLI's own word, so this stops a plain
// shell, a process that merely inherited a pane's variables, and an agent in another pane; it does not
// stop a process of the same user that lies about its id, which could equally read a launch token.
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { handTypedAgentPane, type ReadProcessTable } from './hand-typed-agent-caller'

const AGENTS_ONLY =
  'Only an agent running in an Orca terminal pane or chat on this computer can write to its owner: one Orca launched, or one typed into an Orca terminal on macOS or Linux, calling orca itself. Run this from inside that agent, not from a plain shell.'

export async function authorOf(
  context: RpcContext,
  callerPid: number | undefined,
  readProcessTable?: ReadProcessTable
): Promise<OwnerMessageAuthor> {
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      worktreeId: session.workspaceId,
      paneKey: session.paneKey,
      orcaSessionId: session.orcaSessionId
    }
  }
  const terminal = context.runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller(
    context.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  const paneKey =
    terminal?.paneKey ?? (await handTypedAgentPane(context, callerPid, readProcessTable))
  if (!paneKey) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return {
    worktreeId: context.runtime.parts.records.getTerminalWorktreeIdForPaneKey(paneKey),
    paneKey,
    orcaSessionId: null
  }
}
