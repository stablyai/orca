import type { AgentSessionRecord } from '../../../../../../shared/agent-session/lifecycle/agent-session-record'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../../../shared/agent-launch/permissions/agent-chat-permission-mode-option-id'
import { structuredAgentSessionCreateParams } from '../../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { randomUUID } from 'node:crypto'
import type { RpcContext } from '../../../core'
import type { ThreadOrigin } from '../../../../../../shared/agent-session/lifecycle/thread-location'
import { structuredAgentSessionTabId } from '../../../../../../shared/agent-session/view/structured-agent-session-projection'
const intents = new Map<string, { origin: ThreadOrigin; workspaceId: string; expires: number }>()
// 窗口身份来自 IPC 分发，调用方不能在参数中指定。
export function desktop(ctx: RpcContext) {
  const { windowKey, connectionId } = ctx
  if (
    ctx.caller?.kind !== 'desktop' ||
    ctx.clientId !== 'desktop-renderer' ||
    !windowKey ||
    !connectionId ||
    ctx.pairedDeviceId
  ) {
    return null
  }
  return { windowKey, connectionId, callerKey: 'desktop-renderer' as const }
}
// 匹配创建窗口和工作区后消费一次性凭据。
export function takeNewThreadOrigin(
  ctx: RpcContext,
  id: string,
  workspaceId: string,
  tabId?: string
) {
  const entry = intents.get(id)
  if (!entry) {
    return
  }
  const owner = desktop(ctx)
  if (
    !owner ||
    owner.windowKey !== entry.origin.windowKey ||
    owner.connectionId !== entry.origin.connectionId ||
    entry.workspaceId !== workspaceId ||
    ctx.runtime.threadRequestGeneration(owner.windowKey) !== entry.origin.windowGeneration ||
    entry.expires < Date.now()
  ) {
    return
  }
  intents.delete(id)
  return { ...entry.origin, tabId: tabId ?? structuredAgentSessionTabId(id) }
}

// 将宿主窗口和原始工作区绑定到只能使用一次的创建意图。
export function reserveNewThread(
  ctx: RpcContext,
  id: string,
  workspaceId: string,
  owner: NonNullable<ReturnType<typeof desktop>>
) {
  const windowGeneration = ctx.runtime.threadRequestGeneration(owner.windowKey)
  if (!windowGeneration) {
    return false
  }
  for (const [key, value] of intents) {
    if (value.expires < Date.now()) {
      intents.delete(key)
    }
  }
  intents.set(id, {
    workspaceId,
    expires: Date.now() + 60000,
    origin: {
      ...owner,
      windowGeneration,
      kind: 'new-thread',
      generation: randomUUID(),
      tabId: structuredAgentSessionTabId(id)
    }
  })
  return true
}

// 空线程迁移必须保留原模型选择，包括从未指定模型的情况。
export function threadTargetCreateParams(
  source: Pick<AgentSessionRecord, 'provider' | 'options' | 'permissionMode'>,
  targetId: string,
  workspaceId: string,
  operation: string
) {
  return structuredAgentSessionCreateParams({
    sessionId: targetId,
    agent: source.provider,
    worktree: `id:${workspaceId}`,
    optionsMode: 'replace-model-selection',
    // 记录将权限单独保存，创建参数则从 options 读取。
    options: source.permissionMode
      ? { ...source.options, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: source.permissionMode }
      : (source.options ?? {}),
    randomUuid: () => operation.slice(14),
    now: Number(operation.slice(0, 13))
  })
}
