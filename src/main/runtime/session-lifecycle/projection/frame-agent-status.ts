import type { AgentStatusEntry } from '../../../../shared/agent-status/contracts/agent-status-types'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  conversationLaunchStatement,
  launchStatement,
  type PtyLaunchFacts
} from '../../terminal/launch/launch-evidence'

/** A pane's projected agent status as a session-tabs frame publishes it. The frame names its
 *  worktree on every agent: a restored row without a live PTY names none, and clients decide row
 *  ownership (and retraction) by worktree. A session its user ended is marked so clients forget it. The turn stamp and owner's launch fact travel on the tab. */
export function frameAgentStatus(
  projected: (AgentStatusEntry & { turnCompletedAt?: number }) | undefined,
  worktreeId: string,
  pty?: PtyLaunchFacts | null,
  /** Read only for a status that names a session. */
  resumeRetired: () => boolean = () => false,
  rows?: readonly AgentStatusIpcPayload[]
): { agentStatus?: AgentStatusEntry; projectedTurnCompletedAt?: number; launchAttested?: boolean } {
  if (!projected) {
    return {}
  }
  const { turnCompletedAt, ...fields } = projected
  const report =
    fields.providerSession &&
    rows?.find(
      (row) =>
        row.agentType === fields.agentType &&
        agentProviderSessionsEqual(fields.agentType, row.providerSession, fields.providerSession)
    )
  const statement = fields.providerSession
    ? report && conversationLaunchStatement(pty, report)
    : launchStatement(pty, fields.agentType)
  return {
    agentStatus: {
      ...fields,
      worktreeId,
      ...(fields.providerSession && resumeRetired() ? { resumeRetired: true as const } : {})
    },
    ...(statement !== undefined ? { launchAttested: statement !== null } : {}),
    ...(turnCompletedAt !== undefined ? { projectedTurnCompletedAt: turnCompletedAt } : {})
  }
}
