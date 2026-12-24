import { verifyThreadAdmission, type ThreadAdmission } from '../launch/thread-directory-generation'
import type { ThreadOrigin } from '../../../../shared/agent-session/lifecycle/thread-location'
import { isDeepStrictEqual } from 'node:util'
import { agentSessionNeverStarted } from '../../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import type { AgentSessionStoreState } from './agent-session-store-state'

export type ThreadRetirement = {
  directory: ThreadAdmission
  origin: ThreadOrigin
  targetId: string
  operation: string
  workspaceId: string
  targetWorkspaceId: string
  targetTabId: string
  windowGeneration: string
  expires: number
}
// 只允许原窗口创建、仍在第一代标签中的未启动会话。
export function ownsUnsentThread(
  record: AgentSessionRecord | null | undefined,
  tabId: string | null | undefined,
  owner: Pick<ThreadOrigin, 'callerKey' | 'connectionId' | 'windowKey'>,
  pendingSource?: string
): record is AgentSessionRecord & { threadOrigin: ThreadOrigin } {
  const origin = record?.threadOrigin
  return Boolean(
    record &&
    origin?.kind === 'new-thread' &&
    origin.tabId === tabId &&
    tabId &&
    origin.connectionId === owner.connectionId &&
    origin.windowKey === owner.windowKey &&
    origin.callerKey === owner.callerKey &&
    origin.pendingSource === pendingSource &&
    !origin.retiredTo &&
    !record.reopenedAt &&
    !record.forkedFrom &&
    !record.lastTurn &&
    !record.launchedAccount &&
    !record.conversationCommand &&
    !record.rewind &&
    record.location.executionHostId === LOCAL_EXECUTION_HOST_ID &&
    record.location.wslDistro === null &&
    agentSessionNeverStarted(record)
  )
}
// 写入线程内同时转移资格和收起来源，任一代次漂移即中止。
export function retireUnsentThread(
  state: AgentSessionStoreState,
  sourceId: string,
  guard: ThreadRetirement
) {
  const source = state.records.get(sourceId)
  const target = state.records.get(guard.targetId)
  if (
    !ownsUnsentThread(source, state.sessionTabs?.tabIdFor(sourceId), guard.origin) ||
    !ownsUnsentThread(
      target,
      state.sessionTabs?.tabIdFor(guard.targetId),
      guard.origin,
      sourceId
    ) ||
    !guard.windowGeneration ||
    source.threadOrigin.windowGeneration !== guard.windowGeneration ||
    target.threadOrigin.windowGeneration !== guard.windowGeneration ||
    source.threadOrigin.tabId !== guard.origin.tabId ||
    target.threadOrigin.tabId !== guard.targetTabId ||
    source.threadOrigin.generation !== guard.origin.generation ||
    target.threadOrigin.generation !== guard.operation ||
    !target.threadDirectory ||
    source.location.workspaceId !== guard.workspaceId ||
    target.location.workspaceId !== guard.targetWorkspaceId ||
    source.provider !== target.provider ||
    source.permissionMode !== target.permissionMode ||
    !isDeepStrictEqual(source.accountHome, target.accountHome) ||
    !isDeepStrictEqual(source.options ?? {}, target.options ?? {})
  ) {
    throw new Error('thread_switch_stale')
  }
  // 真实写线程取到 SQLite 写锁后也要核对解析目录前的同一代次。
  verifyThreadAdmission(guard.directory, target)
  state.records.set(sourceId, {
    ...source,
    threadOrigin: { ...source.threadOrigin, retiredTo: guard.targetId }
  })
  const { pendingSource: _pending, ...next } = target.threadOrigin
  state.records.set(guard.targetId, { ...target, threadOrigin: next })
}

export type TabVisibilityCommand = {
  kind: 'tab-visibility'
  onlyIfUnsent?: ThreadRetirement
  writerFence?: Int32Array
  sessionId: string
  visible: boolean
  tabId?: string
  legacyTabIds: readonly string[]
  /** Hide the tab but keep the chat open. */
  background?: true
  now?: number
}

export type AgentSessionTabVisibilityOptions = {
  onlyIfUnsent?: ThreadRetirement
  writerFence?: Int32Array
  check?: () => void
  capture?: (tabId: string | null) => void
  /** Hide the tab but keep the chat open (see `isSessionInBackground`). */
  background?: boolean
  now?: number
}

// 普通关闭永久取消新建来源，重开不会继承。
export function invalidateThreadOrigin(
  state: AgentSessionStoreState,
  sessionId: string,
  visible: boolean
) {
  const current = state.records.get(sessionId)
  if (current?.threadOrigin && Boolean(current.threadOrigin.retiredTo) === visible) {
    const { threadOrigin: _origin, ...rest } = current
    state.records.set(sessionId, rest)
  }
}

// 只读取同一 SQL 事务留下的来源和继承标记，连接重建不影响已提交的证明。
export function recordedThreadRetirement(
  source: AgentSessionRecord | null | undefined,
  target: AgentSessionRecord | null | undefined,
  sourceTab: string | null | undefined,
  targetTab: string | null | undefined,
  operation: string
) {
  const origin = source?.threadOrigin
  const successor = target?.threadOrigin
  return (
    !!origin?.retiredTo &&
    origin.retiredTo === target?.sessionId &&
    !sourceTab &&
    !!targetTab &&
    successor?.tabId === targetTab &&
    !successor.pendingSource &&
    successor.generation === operation &&
    origin.windowGeneration === successor.windowGeneration &&
    origin.windowKey === successor.windowKey &&
    origin.connectionId === successor.connectionId
  )
}
