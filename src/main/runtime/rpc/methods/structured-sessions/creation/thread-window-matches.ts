import { holdAgentSessionPublicationFence } from '../../../../agent-session/agent-session-publication-fence'
import type { OrcaRuntimeService } from '../../../../orca-runtime'
import type { AgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import { structuredAgentSessionHostTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-host-tab-id'

// 视图的宿主标签与会话表的槽位可使用不同地址，缺少视图不能证明归属。
export function threadWindowMatches(
  runtime: OrcaRuntimeService,
  record: AgentSessionRecord,
  active = false
) {
  const {
    threadOrigin: origin,
    sessionId,
    location: { workspaceId }
  } = record
  const raw = runtime.currentLocalStructuredSessionPresentation(sessionId)
  if (
    !origin?.windowGeneration ||
    !raw ||
    raw.worktreeId !== workspaceId ||
    (raw.tabId !== origin.tabId && raw.tabId !== structuredAgentSessionHostTabId(sessionId)) ||
    runtime.threadWindowGeneration(raw.worktreeId) !== origin.windowGeneration ||
    runtime.windowOwnership.groups.ownerOfTab(
      runtime.resolveWorkspaceIdentity(raw.worktreeId),
      raw.tabId
    ) !== origin.windowKey
  ) {
    return false
  }
  return (
    !active ||
    (runtime.isActiveStructuredAgentSessionTab(workspaceId, sessionId) &&
      runtime.windowOwnership.activeWorkspaceOf(origin.windowKey)?.workspaceKey === workspaceId)
  )
}

// 布局、配对及窗口所有权变动与 SQL 提交争用同一原子栅栏。
export function holdThreadWindow(
  runtime: OrcaRuntimeService,
  source: AgentSessionRecord,
  target: AgentSessionRecord
) {
  const {
    sessionId: id,
    location: { workspaceId }
  } = source
  const targetId = target.sessionId
  const lease = holdAgentSessionPublicationFence([
    'thread-desktop',
    `thread-layout:${workspaceId}`,
    `thread-layout:${target.location.workspaceId}`,
    `thread-switch:${id}`,
    `thread-switch:${targetId}`
  ])
  const off = runtime.windowOwnership.onStateChanged(() => {
    Atomics.compareExchange(lease.fence, 0, 1, 0)
  })

  return {
    fence: lease.fence,
    release: () => {
      off()
      lease.release()
    }
  }
}
