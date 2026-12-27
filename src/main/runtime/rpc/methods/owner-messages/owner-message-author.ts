// Who is writing to the owner: the agent the host verified, never a name the request carries.
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'

const AGENTS_ONLY =
  'Only an agent that Orca started in a terminal pane or chat can write to its owner. Run this from inside that agent, not from a plain shell.'

/** A chat by its session, a terminal agent by its pane, process and launch, so a later agent in the
 *  same pane is someone else. */
export function authorOf(
  context: Pick<
    RpcContext,
    'runtime' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
  >
): OwnerMessageAuthor {
  const { runtime } = context
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      worktreeId: session.workspaceId,
      paneKey: session.paneKey,
      orcaSessionId: session.orcaSessionId,
      processIncarnation: session.terminalHandle
        ? runtime.getTerminalProcessIncarnation(session.terminalHandle)
        : null,
      launchTokenHash: null
    }
  }
  const terminal = runtime.verifyOrchestrationCompatibilityCaller(
    context.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  if (!terminal) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return {
    worktreeId: runtime.getTerminalWorktreeIdForPaneKey(terminal.paneKey),
    paneKey: terminal.paneKey,
    orcaSessionId: null,
    processIncarnation: terminal.processIncarnation,
    launchTokenHash: terminal.launchTokenHash
  }
}
