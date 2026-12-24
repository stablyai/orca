import { captureThreadAdmission, verifyThreadAdmission } from './thread-directory-generation'
import { revokeAgentSessionPublicationFences } from '../agent-session-publication-fence'
import type { ThreadDirectory } from '../../../../shared/agent-session/lifecycle/thread-location'
import { realpath, stat } from 'node:fs/promises'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  AgentSessionRefusalError,
  refuseUnclassified
} from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

const switching = new Map<string, { operation: string; expires: number }>()
// 按操作占用会话，失败后的旧请求不得解开新操作。
export function reserveThreadSwitch(sessionId: string, id: string) {
  if (threadSwitchPending(sessionId)) {
    throw new Error('thread_switch_busy')
  }
  switching.set(sessionId, { operation: id, expires: Date.now() + 120_000 })
}
// 仅解除相同操作持有的占用。
export function releaseThreadSwitch(sessionId: string, id: string) {
  if (switching.get(sessionId)?.operation === id) {
    revokeAgentSessionPublicationFences([`thread-switch:${sessionId}`])
    switching.delete(sessionId)
  }
}
// 渲染进程崩溃后不遗留永久锁，过期操作也不得再收起来源。
export function threadSwitchPending(sessionId: string, operation?: string) {
  const pending = switching.get(sessionId)
  if (pending && pending.expires <= Date.now()) {
    revokeAgentSessionPublicationFences([`thread-switch:${sessionId}`])
    switching.delete(sessionId)
    return false
  }
  return Boolean(pending && (operation === undefined || operation === pending.operation))
}
// 同路径被替换、重建或符号链接改指均须重新选择。
export async function identifyThreadDirectory(path: string): Promise<ThreadDirectory> {
  const real = await realpath(path)
  const info = await stat(real, { bigint: true })
  if (!info.isDirectory() || !info.ino) {
    throw new Error('thread_directory_unavailable')
  }
  return {
    path,
    real,
    device: String(info.dev),
    inode: String(info.ino),
    birth: String(info.birthtimeNs)
  }
}
// 拒绝正在迁移或已收起的聊天继续接收输入。
export function assertThreadAvailable(record?: AgentSessionRecord | null) {
  if (record && (threadSwitchPending(record.sessionId) || record.threadOrigin?.retiredTo)) {
    throw new AgentSessionRefusalError(
      refuseUnclassified('execution_owner_reconciling', 'The thread location is changing.')
    )
  }
}
// 首次执行前按真实路径和文件身份复核目标。
export async function assertThreadDirectory(
  record?: AgentSessionRecord | null,
  resolve?: (id: string) => Promise<string>
) {
  assertThreadAvailable(record)
  const admission = captureThreadAdmission(record)
  if (!record || !admission) {
    return
  }
  const expected = admission.directory
  try {
    if (!resolve) {
      throw new Error('thread_workspace_unavailable')
    }
    const path = await resolve(record.location.workspaceId)
    const actual = await identifyThreadDirectory(path)
    verifyThreadAdmission(admission, record)
    if (
      actual.path === expected.path &&
      actual.real === expected.real &&
      actual.device === expected.device &&
      actual.inode === expected.inode &&
      actual.birth === expected.birth
    ) {
      assertThreadAvailable(record)
      return
    }
  } catch {
    /* 无法确认路径时拒绝投递。 */
  }
  throw new AgentSessionRefusalError(
    refuseUnclassified(
      'execution_owner_reconciling',
      'The selected thread folder changed. Choose the folder again.'
    )
  )
}

// 写线程照样检查租约截止时间，即使主线程在截止时没有运行。
export function threadSwitchDeadline(id: string) {
  return switching.get(id)?.expires ?? 0
}
