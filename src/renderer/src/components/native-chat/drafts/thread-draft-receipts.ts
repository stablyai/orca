export const THREAD_DRAFT_GUARD = ['thread', 'guard', 'v1'].join('-')
import type { StoredNativeChatComposerDraft } from './native-chat-composer-draft-storage'

export type FirstSend = {
  scope: string
  clientMessageId: string
  fingerprint: string
  revision: number
  draft: StoredNativeChatComposerDraft | null
}
export type Guard = {
  revision: number
  operation?: string
  retired?: boolean
  first?: boolean
  sending?: string
}
export type ThreadTransfer = {
  id: string
  fromRevision: number
  toRevision: number
  history: string
  from: string
  to: string
  profile: string
  workspace: string
  source: StoredNativeChatComposerDraft | null
  target: StoredNativeChatComposerDraft | null
}
export type Receipt = ThreadTransfer & { copied: boolean; activated?: boolean }

// 加载时先核对事务标记，未知格式不能当成空草稿处理。
function object(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

// 区分空快照和损坏的草稿正文。
function snapshot(value: unknown): value is StoredNativeChatComposerDraft | null {
  return (
    value === null ||
    (object(value) &&
      typeof value.text === 'string' &&
      Number.isSafeInteger(value.savedAt) &&
      Array.isArray(value.images))
  )
}

// 校验持久化的版本号和占用标记。
export function isGuard(value: unknown): value is Guard {
  return (
    object(value) &&
    Number.isSafeInteger(value.revision) &&
    (value.operation === undefined || typeof value.operation === 'string') &&
    (value.sending === undefined || typeof value.sending === 'string') &&
    (value.first === undefined || typeof value.first === 'boolean') &&
    (value.retired === undefined || typeof value.retired === 'boolean')
  )
}

// 首发的主键和消息 ID 必须指向同一份快照。
export function isSend(value: unknown, scope: string, id: unknown): value is FirstSend {
  return (
    object(value) &&
    value.scope === scope &&
    typeof id === 'string' &&
    value.clientMessageId === id &&
    Number.isSafeInteger(value.revision) &&
    typeof value.fingerprint === 'string' &&
    snapshot(value.draft)
  )
}

// 恢复只允许一对不同的结构化会话，损坏回执不触发删除。
export function isReceipt(value: unknown, id: string): value is Receipt {
  return (
    object(value) &&
    value.id === id &&
    typeof value.copied === 'boolean' &&
    (value.activated === undefined || typeof value.activated === 'boolean') &&
    (value.history === undefined || typeof value.history === 'string') &&
    (value.fromRevision === undefined || Number.isSafeInteger(value.fromRevision)) &&
    (value.toRevision === undefined || Number.isSafeInteger(value.toRevision)) &&
    typeof value.from === 'string' &&
    value.from.startsWith('agent-session:') &&
    typeof value.to === 'string' &&
    value.to.startsWith('agent-session:') &&
    value.from !== value.to &&
    typeof value.workspace === 'string' &&
    typeof value.profile === 'string' &&
    snapshot(value.source) &&
    snapshot(value.target)
  )
}

// 目录和编辑位置都按目标实体解析，保留多成员项目根与原选区。
export function threadDestinationPosition(tabId: string, selection?: { from: number; to: number }) {
  return selection
    ? { at: 'selection' as const, ...selection, pending: true, target: tabId }
    : undefined
}

// 与启动路径一致，多成员工作区优先采用任务根。
export function threadDestinationDirectory(workspace: {
  path: string
  taskFolderRoot?: string | null
}) {
  return workspace.taskFolderRoot?.trim() || workspace.path
}
