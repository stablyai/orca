import { isFloatingWorkspaceId } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import type { AgentSessionAttachParams } from './structured-agent-session-attach'
import type {
  StructuredAgentSessionAttachContext,
  StructuredAgentSessionAttachOptions
} from './structured-agent-session-attach-context'
import type { StructuredAgentSessionAttachLock } from './structured-agent-session-attach-lock'

import '../operations/structured-agent-session-mutation-admission'
import { refuseAgentSessionMutation } from '../operations/structured-agent-session-mutation-refusals'
import { structuredAgentSessionConversationFence } from '../host/structured-agent-session-provider-child'
import { openConversationForWrite } from '../operations/structured-agent-session-send-preparation'
import { withAgentSessionCreatePhase } from '../../../observability/agent-session-instrumentation'
import { getOrcadStopTerminalAdmission } from '../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { TERMINAL_UPDATE_ADMISSION_CLOSED_MESSAGE } from '../../../runtime/terminal/stop/terminal-update-admission'
import { refuseUnclassified } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

/** Pin an explicit launch folder, a floating workspace folder, or a multi-repo project's configured agentCwd. */
export async function resolveInitialAgentSessionLaunchDirectory(
  deps: Pick<
    StructuredAgentSessionAttachContext['deps'],
    'resolveWorkspacePath' | 'resolveProjectAgentLaunchDirectory'
  >,
  workspaceId: string,
  hostLaunchDirectory?: string,
  wait: <T>(promise: Promise<T>) => Promise<T> = (promise) => promise
): Promise<string | undefined> {
  if (hostLaunchDirectory !== undefined) {
    return hostLaunchDirectory
  }
  if (isFloatingWorkspaceId(workspaceId)) {
    const resolved = await wait(Promise.resolve(deps.resolveWorkspacePath?.(workspaceId)))
    if (!resolved) {
      throw new Error('floating_agent_session_launch_directory_unavailable')
    }
    return resolved
  }
  return deps.resolveProjectAgentLaunchDirectory
    ? wait(Promise.resolve(deps.resolveProjectAgentLaunchDirectory(workspaceId)))
    : undefined
}

/** Ordinary recovery observes the old death proof before reservation can replace it. */
export async function prepareStructuredAgentSessionAttach(
  context: StructuredAgentSessionAttachContext,
  params: AgentSessionAttachParams,
  options: StructuredAgentSessionAttachOptions,
  lock: StructuredAgentSessionAttachLock
) {
  const sessionId = params.envelope.sessionId
  // A warm shared provider can take a new chat without passing the process spawn gate.
  if (!context.sessions.get(sessionId)?.child && getOrcadStopTerminalAdmission()?.isClosed()) {
    return refuseAgentSessionMutation(
      refuseUnclassified('execution_owner_reconciling', TERMINAL_UPDATE_ADMISSION_CLOSED_MESSAGE)
    )
  }
  const recordPhase = options.recordPhase
  // Moving the fence requires rebaselining existing readers.
  let fenceBefore = context.sessions.has(sessionId)
    ? structuredAgentSessionConversationFence(context.deps.store, sessionId)
    : null
  const unreconciled = await withAgentSessionCreatePhase('reconcile_leases', recordPhase, () =>
    lock.wait(context.reconcileLeases(sessionId))
  )
  if (unreconciled) {
    return refuseAgentSessionMutation(unreconciled)
  }
  await withAgentSessionCreatePhase('resolve_recovery', recordPhase, () =>
    lock.wait(context.runtimeState.resolveRecovery(sessionId))
  )
  const probe = await withAgentSessionCreatePhase('probe_owner', recordPhase, () =>
    lock.wait(context.runtimeState.probeOwner(sessionId))
  )
  const { priorRecord, priorDeathEvidence, opened } = await lock.commit(async () => {
    const priorRecord = context.deps.store.getRecord(sessionId)
    const priorDeathEvidence = priorRecord?.lease.deathEvidence ?? null
    const opened =
      priorRecord && !context.sessions.has(sessionId)
        ? await openConversationForWrite(
            context.openConversation,
            params.envelope,
            context.deps.logger
          )
        : { ok: true as const }
    if (opened.ok && priorRecord && fenceBefore === null) {
      fenceBefore = structuredAgentSessionConversationFence(context.deps.store, sessionId)
    }
    return { priorRecord, priorDeathEvidence, opened }
  })
  if (!opened.ok) {
    return opened
  }
  // Pinned when the host named a folder (adopted/forked chat), the workspace floats, or project agentCwd applies.
  const launchDirectory = priorRecord
    ? undefined
    : await resolveInitialAgentSessionLaunchDirectory(
        context.deps,
        params.location.workspaceId,
        options.hostLaunchDirectory,
        (promise) => lock.wait(promise)
      )
  return { ok: true as const, fenceBefore, priorRecord, priorDeathEvidence, probe, launchDirectory }
}
