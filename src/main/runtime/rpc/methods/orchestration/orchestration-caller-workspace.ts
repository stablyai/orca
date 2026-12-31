/** Resolve structured coordinators through session authority, as pane/incarnation getters do.
 * showTerminal requires a real PTY; fabricating its writable fields would break terminal verbs for chat workers. */

import type { RuntimeOrchestrationPart } from '../../../orchestration/runtime-orchestration-part'
import type { TerminalQueriesPart } from '../../../terminal/query/terminal-queries-part'
import type { OrchestrationEntryCaller } from '../../../orchestration/addressing/orchestration-caller-identity'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'

export type DispatchCallerWorkspaceRuntime = {
  parts: {
    orchestration: Pick<RuntimeOrchestrationPart, 'getOrchestrationDispatchAuthority'>
    queries: Pick<TerminalQueriesPart, 'showTerminal'>
  }
}

export async function resolveDispatchCallerWorktreeId(
  runtime: DispatchCallerWorkspaceRuntime,
  callerHandle: string,
  callerSession: OrchestrationEntryCaller | undefined
): Promise<string> {
  // A paired Orca has no workspace here, so `current` and `new-child` refuse as for an unmanaged one.
  if (callerSession?.kind === 'peer') {
    return PEER_COORDINATOR_HAS_NO_WORKSPACE
  }
  // A session caller's workspace is on its record, whichever owner (chat or terminal) holds it.
  if (callerSession) {
    return callerSession.workspaceId
  }
  if (isStructuredWorkerHandle(callerHandle)) {
    const worktreeId =
      runtime.parts.orchestration.getOrchestrationDispatchAuthority(callerHandle)?.worktreeId ??
      null
    if (worktreeId) {
      return worktreeId
    }
  }
  return (await runtime.parts.queries.showTerminal(callerHandle)).worktreeId
}

const PEER_COORDINATOR_HAS_NO_WORKSPACE = 'peer-coordinator-has-no-workspace'
