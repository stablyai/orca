// Who is writing to the owner, or reading what the owner answered: the agent the host verified, never a
// name the request carries. Accepted: an Orca chat session; an agent Orca launched (its launch token); or,
// on macOS and Linux, an agent typed by hand into an Orca terminal on this computer, when the calling
// `orca` process runs under that agent in front of the pane it names. The process id is the CLI's own
// word, so this stops a plain shell, a process that merely inherited a pane's variables, and an agent in
// another pane; it does not stop a process of the same user that lies about its id, which could equally
// read a launch token.
import { createHash } from 'node:crypto'
import {
  LOCAL_EXECUTION_HOST_ID,
  toSshExecutionHostId
} from '#shared/execution-host/execution-host'
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { isEquivalentPaneKey } from '#shared/workspace-layout/stable-pane-id'
import { InvalidArgumentError, type RpcContext } from '../../core'
import {
  handTypedAgentPane,
  type ReadAgentProcess,
  type ReadProcessTable
} from './hand-typed-agent-caller'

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
    worktreeId: runtime.parts.records.getTerminalWorktreeIdForPaneKey(terminal.paneKey),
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

/** A local agent Orca launched before a restart left its launch unprovable to the caller check: its token
 *  still matches the launch main holds again for that same process, so it stays the agent it was when it
 *  asked, known by the same launch hash. */
function heldLaunchAgentOf(context: AgentContext): OwnerMessageAuthor | null {
  const evidence = context.orchestrationCompatibilityEvidence
  const launchToken = evidence?.launchToken?.trim() ?? ''
  const terminalHandle = evidence?.terminalHandle?.trim() ?? ''
  const paneKey = evidence?.paneKey?.trim() ?? ''
  if (!launchToken || !terminalHandle || !paneKey || evidence?.host !== undefined) {
    return null
  }
  const { runtime } = context
  const { orchestration } = runtime.parts
  const terminal = orchestration.getOrchestrationDispatchAuthority(terminalHandle)
  if (
    !terminal?.processIncarnation ||
    !terminal.paneKey ||
    terminal.hostScope.kind !== 'local' ||
    !isEquivalentPaneKey(terminal.paneKey, paneKey)
  ) {
    return null
  }
  const launchTokenHash = createHash('sha256').update(launchToken).digest('hex')
  // The pane the caller names, as askingAgentOf proves it: only an exact live pane skips hook attestation.
  const confirmed = orchestration.orchestrationCallerVerifier.confirmAgent(
    paneKey,
    { processIncarnation: terminal.processIncarnation, launchTokenHash },
    (key) => runtime.parts.records.getTerminalHandleForPaneKey(key)
  )
  return confirmed === terminalHandle
    ? {
        worktreeId: runtime.parts.records.getTerminalWorktreeIdForPaneKey(terminal.paneKey),
        paneKey: terminal.paneKey,
        orcaSessionId: null,
        processIncarnation: terminal.processIncarnation,
        launchTokenHash,
        askerHost: LOCAL_EXECUTION_HOST_ID
      }
    : null
}

/** The agent behind a call, or null: as askingAgentOf proves it, else by the launch main holds again after
 *  a restart, else by its agent process (an agent typed by hand, or one whose launch is not held), known
 *  then by that process's mark. */
export async function verifiedAgentOf(
  context: AgentContext & Pick<RpcContext, 'caller'>,
  callerPid: number | undefined,
  readProcessTable?: ReadProcessTable,
  readProcess?: ReadAgentProcess
): Promise<OwnerMessageAuthor | null> {
  const proved = askingAgentOf(context) ?? heldLaunchAgentOf(context)
  if (proved) {
    return proved
  }
  const agent = await handTypedAgentPane(context, callerPid, readProcessTable, readProcess)
  return agent
    ? {
        worktreeId: context.runtime.parts.records.getTerminalWorktreeIdForPaneKey(agent.paneKey),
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
  readProcessTable?: ReadProcessTable,
  readProcess?: ReadAgentProcess
): Promise<OwnerMessageAuthor> {
  const author = await verifiedAgentOf(context, callerPid, readProcessTable, readProcess)
  if (!author) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return author
}
