// Who is asking: the agent session the host verified, never a name the request carries.
import type { OwnerInboxAsker } from '../../../orchestration/db/owner-inbox/owner-inbox-entry-rows'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { chatAskerAgentOf, paneAskerAgentOf } from './owner-inbox-asker-agent'

const AGENT_SESSIONS_ONLY =
  'Questions come only from an agent running in an Orca terminal pane or chat. Run this command from inside the agent (for example, Claude started in an Orca terminal), not from a plain shell. WSL terminals are not supported yet.'

/** A chat session by its canonical session, a terminal agent by its verified pane. */
export async function askerOf(
  context: Pick<
    RpcContext,
    'runtime' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
  >
): Promise<OwnerInboxAsker> {
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      worktreeId: session.workspaceId,
      paneKey: session.paneKey,
      orcaSessionId: session.orcaSessionId,
      processIncarnation: session.terminalHandle
        ? context.runtime.getTerminalProcessIncarnation(session.terminalHandle)
        : null,
      ...chatAskerAgentOf(session.orcaSessionId)
    }
  }
  const { runtime } = context
  const terminal = runtime.verifyOrchestrationCompatibilityCaller(
    context.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  if (terminal) {
    return {
      worktreeId: runtime.getTerminalWorktreeIdForPaneKey(terminal.paneKey),
      paneKey: terminal.paneKey,
      orcaSessionId: null,
      processIncarnation: terminal.processIncarnation,
      launchTokenHash: terminal.launchTokenHash,
      ...paneAskerAgentOf(runtime, terminal.paneKey)
    }
  }
  throw new InvalidArgumentError(AGENT_SESSIONS_ONLY)
}
