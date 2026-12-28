/** Resolve structured coordinators through session authority, as pane/incarnation getters do.
 * showTerminal requires a real PTY; fabricating its writable fields would break terminal verbs for chat workers. */

import type { OrcaRuntimeService } from '../../../orca-runtime'
import type { TerminalQueriesPart } from '../../../terminal/query/terminal-queries-part'
import type { OrchestrationEntryCaller } from '../../../orchestration/addressing/orchestration-caller-identity'
import { headlessCoordinatorKey } from '../../../orchestration/addressing/headless-coordinator-key'
import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'

export type DispatchCallerWorkspaceRuntime = Pick<
  OrcaRuntimeService,
  'getOrchestrationDispatchAuthority'
> & {
  parts: { queries: Pick<TerminalQueriesPart, 'showTerminal'> }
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
  // A headless `bot:<name>` caller has no terminal, so it names workspaces explicitly.
  if (headlessCoordinatorKey(callerHandle)) {
    return HEADLESS_CALLER_HAS_NO_WORKSPACE
  }
  if (isStructuredWorkerHandle(callerHandle)) {
    const worktreeId = runtime.getOrchestrationDispatchAuthority?.(callerHandle)?.worktreeId ?? null
    if (worktreeId) {
      return worktreeId
    }
  }
  return (await runtime.parts.queries.showTerminal(callerHandle)).worktreeId
}

const PEER_COORDINATOR_HAS_NO_WORKSPACE = 'peer-coordinator-has-no-workspace'
const HEADLESS_CALLER_HAS_NO_WORKSPACE = 'headless-caller-has-no-workspace'
