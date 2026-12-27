// Who is writing to the owner, or reading what the owner answered: the agent the host verified, never a
// name the request carries.
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'

const AGENTS_ONLY =
  'Only an agent that Orca started in a terminal pane or chat can write to its owner. Run this from inside that agent, not from a plain shell.'

type AgentContext = Pick<
  RpcContext,
  'runtime' | 'orchestrationCaller' | 'orchestrationCompatibilityEvidence'
>

/** A chat by its Orca session alone, the same id delivery reaches; a terminal agent by its pane, process
 *  and launch, so a later agent in the same pane is someone else. Null for anyone else. */
export function askingAgentOf(context: AgentContext): OwnerMessageAuthor | null {
  const { runtime } = context
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      worktreeId: session.workspaceId,
      paneKey: session.paneKey,
      orcaSessionId: session.orcaSessionId,
      processIncarnation: null,
      launchTokenHash: null,
      askerHost: null
    }
  }
  const terminal = runtime.verifyOrchestrationCompatibilityCaller(
    context.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  if (!terminal) {
    return null
  }
  return {
    worktreeId: runtime.getTerminalWorktreeIdForPaneKey(terminal.paneKey),
    paneKey: terminal.paneKey,
    orcaSessionId: null,
    processIncarnation: terminal.processIncarnation,
    launchTokenHash: terminal.launchTokenHash,
    askerHost:
      terminal.hostScope.kind === 'ssh'
        ? toSshExecutionHostId(terminal.hostScope.targetId)
        : LOCAL_EXECUTION_HOST_ID
  }
}

export function authorOf(context: AgentContext): OwnerMessageAuthor {
  const author = askingAgentOf(context)
  if (!author) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return author
}
