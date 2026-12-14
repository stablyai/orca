import {
  matchesPluginChatRecoverySelector,
  pluginChatRecoverySelector
} from '../../../../../plugins/view/plugin-chat-open-admission'
import { clearedInto } from '../../../../orchestration/addressing/session-lineage/structured-session-lineage'
import { worktreeIdsEqual } from '../../../../../../shared/worktree/id'
import { isBotGroupMemberSession } from '../../../../../../shared/bots/bot-group'
import { StructuredWorkspaceUnavailable } from '../../../../session-tabs/chat/structured-workspace-authority'
import { agentSessionExecutionLocationsEqual } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentSessionRecordStore } from '../../../../agent-session/records/agent-session-record-store'
import type { RpcContext } from '../../../core'

export function scopedChatRevealAdmission(
  ctx: RpcContext,
  params: {
    sessionId: string
    viewOnlyWorkspaceId: string
    localPluginChatOpenRequestId: string
  }
) {
  const {
    sessionId,
    viewOnlyWorkspaceId: workspaceId,
    localPluginChatOpenRequestId: requestId
  } = params
  if (ctx.caller?.kind !== 'desktop' || (ctx.callerScope?.kind ?? 'owner') !== 'owner') {
    throw new Error('forbidden')
  }
  const check = () => {
    const selector = ctx.signal?.aborted ? null : pluginChatRecoverySelector(requestId, sessionId)
    if (!selector) {
      throw new Error('forbidden')
    }
    return selector
  }
  const recoverySelector = check()
  return {
    runtime: ctx.runtime,
    sessionId,
    workspaceId,
    recoverySelector,
    check
  }
}

type ScopedRevealAdmission = ReturnType<typeof scopedChatRevealAdmission>

export async function readScopedChatRevealRecord(
  scope: ScopedRevealAdmission,
  store: Pick<AgentSessionRecordStore, 'getConversation'>
) {
  scope.check()
  if (isBotGroupMemberSession(scope.sessionId)) {
    return { ok: false as const, chatUnavailable: 'unsupported' as const }
  }
  const record = store.getConversation(scope.sessionId)
  if (!record || !worktreeIdsEqual(record.location.workspaceId, scope.workspaceId)) {
    return { ok: false as const, chatUnavailable: 'not-found' as const }
  }

  const matches = await matchesPluginChatRecoverySelector(
    scope.recoverySelector,
    record.location,
    scope.runtime
  )
  scope.check()
  const current = store.getConversation(scope.sessionId)
  if (
    !matches ||
    !current ||
    !agentSessionExecutionLocationsEqual(current.location, record.location)
  ) {
    return { ok: false as const, chatUnavailable: 'not-found' as const }
  }
  if (clearedInto(current)) {
    return { ok: false as const, chatUnavailable: 'archived' as const }
  }
  return { ok: true as const, record: current }
}

export async function prepareScopedChatReveal(
  scope: ScopedRevealAdmission,
  store: Parameters<typeof readScopedChatRevealRecord>[1]
) {
  const found = await readScopedChatRevealRecord(scope, store)
  if (!found.ok) {
    return found
  }
  const workspace = await scope.runtime.prepareStructuredAgentSessionRevealWorkspace(
    found.record.location
  )
  try {
    workspace.check()
    scope.check()
    const current = store.getConversation(scope.sessionId)
    if (!current || !agentSessionExecutionLocationsEqual(current.location, found.record.location)) {
      throw new StructuredWorkspaceUnavailable('obsolete')
    }
    if (clearedInto(current)) {
      workspace.release()
      return { ok: false as const, chatUnavailable: 'archived' as const }
    }
    return { ok: true as const, workspace }
  } catch (error) {
    workspace.release()
    throw error
  }
}
