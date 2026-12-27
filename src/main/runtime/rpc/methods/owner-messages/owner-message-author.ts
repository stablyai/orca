// Who wrote an agent's question or note: the agent the host verified, never a name the request carries.
import type { OwnerMessageAuthor } from '../../../orchestration/db/owner-messages/owner-message-store'
import { sessionCallerOf } from '../../../orchestration/addressing/orchestration-caller-identity'
import { InvalidArgumentError, type RpcContext } from '../../core'

const AGENTS_ONLY =
  'Only an agent running in an Orca terminal pane or chat on this computer can write to its owner. Run this from inside that agent, not from a plain shell.'

export async function authorOf(context: RpcContext): Promise<OwnerMessageAuthor> {
  const session = sessionCallerOf(context.orchestrationCaller)
  if (session) {
    return {
      worktreeId: session.workspaceId,
      paneKey: session.paneKey,
      orcaSessionId: session.orcaSessionId
    }
  }
  const terminal = context.runtime.verifyOrchestrationCompatibilityCaller(
    context.orchestrationCompatibilityEvidence,
    { currentRuntimeLaunchSufficient: true }
  )
  const paneKey = terminal?.paneKey ?? (await handTypedAgentPane(context))
  if (!paneKey) {
    throw new InvalidArgumentError(AGENTS_ONLY)
  }
  return {
    worktreeId: context.runtime.getTerminalWorktreeIdForPaneKey(paneKey),
    paneKey,
    orcaSessionId: null
  }
}

/**
 * An agent the owner typed into an Orca terminal has no launch token, so the pane it names is checked
 * instead: on this computer, with agent status reported, and a recognized agent in its foreground.
 * This proves the pane, not the caller; a plain shell there has no agent in front and is refused.
 */
async function handTypedAgentPane({
  runtime,
  orchestrationCompatibilityEvidence: evidence
}: RpcContext): Promise<string | null> {
  const terminalHandle = evidence?.terminalHandle?.trim() ?? ''
  const paneKey = evidence?.paneKey?.trim() ?? ''
  // A WSL or SSH terminal's stamp needs its own verification, which a hand-typed agent lacks.
  if (!terminalHandle || !paneKey || evidence?.host !== undefined) {
    return null
  }
  const authority = runtime.getOrchestrationDispatchAuthority(terminalHandle)
  if (
    !authority?.ptyId ||
    !authority.processIncarnation ||
    authority.paneKey !== paneKey ||
    authority.hostScope.kind !== 'local'
  ) {
    return null
  }
  // Rows can be posted by any shell holding the hook token and outlive the agent: only a first gate.
  if (runtime.getAgentStatusRowsForPane(paneKey).length === 0) {
    return null
  }
  if (!(await runtime.identifyLiveTerminalAgent(terminalHandle))) {
    return null
  }
  // The terminal may have been replaced while its foreground was read.
  const current = runtime.getOrchestrationDispatchAuthority(terminalHandle)
  return current?.processIncarnation === authority.processIncarnation && current.paneKey === paneKey
    ? paneKey
    : null
}
