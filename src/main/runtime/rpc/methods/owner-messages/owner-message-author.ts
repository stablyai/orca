// Who is writing to the owner, or reading what the owner answered: the agent the host verified, never a
// name the request carries. Accepted: an Orca chat session; an agent Orca launched (its launch token); or,
// on macOS and Linux, an agent typed by hand into an Orca terminal on this computer, when the calling
// `orca` process runs under that agent in front of the pane it names. The process id is the CLI's own
// word, so this stops a plain shell, a process that merely inherited a pane's variables, and an agent in
// another pane; it does not stop a process of the same user that lies about its id, which could equally
// read a launch token.
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'
import { handTypedAgentPane, type ReadProcessTable } from './hand-typed-agent-caller'

const AGENTS_ONLY =
  'Only an agent running in an Orca terminal pane or chat on this computer can write to its owner: one Orca launched, or one typed into an Orca terminal on macOS or Linux, calling orca itself. Run this from inside that agent, not from a plain shell.'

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
  const terminal = runtime.parts.orchestration.verifyOrchestrationCompatibilityCaller(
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

/** The agent behind a call, or null: as askingAgentOf proves it, else by its agent process (an agent typed
 *  by hand, or one whose launch an Orca restart left unprovable), known then by that process's mark. */
export async function verifiedAgentOf(
  context: AgentContext & Pick<RpcContext, 'caller'>,
  callerPid: number | undefined,
  readProcessTable?: ReadProcessTable
): Promise<OwnerMessageAuthor | null> {
  const proved = askingAgentOf(context)
  if (proved) {
    return proved
  }
  const agent = await handTypedAgentPane(context, callerPid, readProcessTable)
  return agent
    ? {
        worktreeId: context.runtime.getTerminalWorktreeIdForPaneKey(agent.paneKey),
        paneKey: agent.paneKey,
        orcaSessionId: null,
        processIncarnation: agent.processIncarnation,
        launchTokenHash: agent.agentMark,
        askerHost: LOCAL_EXECUTION_HOST_ID
      }
    : null
}

export async function authorOf(
  context: AgentContext & Pick<RpcContext, 'caller'>,
  callerPid: number | undefined,
  readProcessTable?: ReadProcessTable
): Promise<OwnerMessageAuthor> {
  const author = await verifiedAgentOf(context, callerPid, readProcessTable)
  if (!author) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return author
}
