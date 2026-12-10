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
    viewOnlyWorkspaceSelector?: string
    localPluginChatOpenRequestId?: string
    navigation?: 'caller'
  }
) {
  const {
    sessionId,
    viewOnlyWorkspaceId: workspaceId,
    localPluginChatOpenRequestId: requestId
  } = params
  const localDesktop =
    ctx.caller?.kind === 'desktop' && (ctx.callerScope?.kind ?? 'owner') === 'owner'
  const pairedDesktop =
    params.navigation === 'caller' &&
    ctx.caller?.kind === 'paired-device' &&
    !ctx.caller.agent &&
    ctx.callerScope?.kind === 'runtime-paired' &&
    !ctx.callerScope.browser
  if (ctx.signal?.aborted || (requestId ? !localDesktop : !pairedDesktop)) {
    throw new Error('forbidden')
  }
  const recoverySelector = requestId ? pluginChatRecoverySelector(requestId, sessionId) : null
  if (requestId && !recoverySelector) {
    throw new Error('forbidden')
  }
  const check = () => {
    if (ctx.signal?.aborted || (requestId && !pluginChatRecoverySelector(requestId, sessionId))) {
      throw new Error('forbidden')
    }
  }
  check()
  return {
    runtime: ctx.runtime,
    sessionId,
    workspaceId,
    recoverySelector,
    pairedSelector: params.viewOnlyWorkspaceSelector ?? `id:${workspaceId}`,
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

  const matches = scope.recoverySelector
    ? await matchesPluginChatRecoverySelector(
        scope.recoverySelector,
        record.location,
        scope.runtime
      )
    : await scope.runtime.resolveStructuredAgentSessionLocation(scope.pairedSelector).then(
        (location) =>
          worktreeIdsEqual(location.workspaceId, record.location.workspaceId) &&
          agentSessionExecutionLocationsEqual(
            { ...location, workspaceId: record.location.workspaceId },
            record.location
          ),
        () => false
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
