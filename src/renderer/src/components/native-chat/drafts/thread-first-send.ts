import { markedThreadTarget } from './thread-send-transactions'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { unsentThread } from '@/lib/agent-session/unsent-thread'
import { nativeChatComposerDraftStorage } from './native-chat-composer-draft-storage'
import {
  load,
  hasLocalChange,
  records,
  refusedScopes,
  installNativeChatDraftRecord,
  notifyScope
} from './native-chat-composer-draft-memory'
import { nativeChatComposerDraftWriteSettled } from './native-chat-composer-draft-persistence'
import { savedForm } from './native-chat-composer-draft-saved-form'
import { structuredAgentSessionIdOfDraftScope } from './native-chat-draft-scope'
import type { FirstSend } from './native-chat-thread-transfer'

type ThreadSubmission = {
  record: ReturnType<typeof records.get>
  revision: number
}

// 保护状态取自宿主和持久层。另一窗口尚未收到广播时也不能绕过首发互斥。
export async function withThreadSend<T>(
  scope: string,
  local: boolean,
  normal: () => Promise<T>,
  guarded: (sessionId: string, submission: ThreadSubmission) => Promise<T>,
  blocked: () => T,
  inspect = unsentThread
): Promise<T> {
  const sessionId = structuredAgentSessionIdOfDraftScope(scope)
  if (!sessionId || !local) {
    return normal()
  }
  const thread = nativeChatComposerDraftStorage().thread
  if (
    !thread?.first.has(scope) &&
    !thread?.sending.has(scope) &&
    !thread?.protectedScope(scope) &&
    !markedThreadTarget(scope)
  ) {
    return normal()
  }
  // 提交时固定内存版本。只有这份草稿本身未落盘时，才接受其本窗写入产生的持久版本。
  const record = records.get(scope)
  const revision = thread?.versionOf(scope) ?? 0
  const saving = hasLocalChange(scope)
  await hydrateNativeChatComposerDrafts()
  if (
    saving &&
    (!(await nativeChatComposerDraftWriteSettled(scope)) ||
      records.get(scope) !== record ||
      hasLocalChange(scope))
  ) {
    return blocked()
  }
  const submission = { record, revision: saving ? (thread?.versionOf(scope) ?? 0) : revision }
  const result = await inspect({ action: 'inspect', sessionId, protectionOnly: true }).catch(
    () => null
  )
  if (
    !result ||
    load.gaveUp ||
    !load.hydrated ||
    records.get(scope) !== submission.record ||
    thread?.versionOf(scope) !== submission.revision
  ) {
    return blocked()
  }
  if (
    !result.protected &&
    !thread?.first.has(scope) &&
    !thread?.protectedScope(scope) &&
    !thread?.sending.has(scope)
  ) {
    return normal()
  }
  if (!thread || !navigator.locks) {
    return blocked()
  }
  return navigator.locks.request(`orca-first:${scope}`, { ifAvailable: true }, async (lock) => {
    if (!lock || thread.sending.has(scope) || thread.protectedScope(scope)) {
      return blocked()
    }
    try {
      return await guarded(sessionId, submission)
    } finally {
      const pending = thread.sending.get(scope)
      if (pending) {
        watchThreadSend(pending)
      }
    }
  })
}

// 先等本窗口写入落盘，最后由 IndexedDB 决定哪一个窗口能申请首发 ID。
export async function claimThreadSend(
  scope: string,
  fingerprint: string,
  submission: ThreadSubmission
) {
  const thread = nativeChatComposerDraftStorage().thread
  const { record, revision } = submission
  if (
    !thread ||
    !(await nativeChatComposerDraftWriteSettled(scope)) ||
    record !== records.get(scope) ||
    hasLocalChange(scope) ||
    refusedScopes.has(scope)
  ) {
    return null
  }
  const draft = record ? savedForm(record) : null
  const storage = nativeChatComposerDraftStorage()
  const clean = () => !hasLocalChange(scope) && records.get(scope) === record
  const stored = await storage.read(scope, clean)
  if (!clean() || !thread.same(stored, draft) || thread.protectedScope(scope)) {
    return null
  }
  return thread.claim(scope, fingerprint, draft, true, revision)
}
// 交付由宿主回执决定。能否清稿另看同一编辑代次在事务前后是否都未发生变化。
export async function settleThreadSend(
  send: FirstSend,
  source: 'observer' | 'caller' | 'not-created' = 'observer'
) {
  const thread = nativeChatComposerDraftStorage().thread
  const { scope, clientMessageId, fingerprint } = send
  const sessionId = structuredAgentSessionIdOfDraftScope(scope)
  if (!sessionId || !thread || thread.sending.get(scope) !== send) {
    return false
  }
  const record = records.get(scope)
  const unchanged = () => !hasLocalChange(scope) && records.get(scope) === record
  const clean = unchanged()
  const answer =
    source === 'not-created'
      ? 'rejected'
      : (await unsentThread({ action: 'answer', sessionId, clientMessageId, fingerprint })).answer
  if (!answer || answer === 'waiting') {
    return false
  }
  const original = clean && thread.same(record ? savedForm(record) : null, send.draft)
  const stable = await thread.finish(send, answer, () => original && unchanged())
  // 结算期间新输入可能仍在防抖期。先走现有持久化路径，不能依赖页面继续存活。
  if (!stable && hasLocalChange(scope)) {
    await nativeChatComposerDraftWriteSettled(scope)
  }
  const delivered = answer === 'accepted'
  const clear = delivered && stable && unchanged()
  if (clear && source === 'observer') {
    installNativeChatDraftRecord(scope)
  }
  notifyScope(scope)
  if (thread.conflicts.has(clientMessageId)) {
    if (stable && unchanged()) {
      // 只有原稿仍完整保留时才清理临时副本。清理失败时副本可在重启后取回。
      void thread.dismiss(scope, clientMessageId).catch(() => {})
    } else {
      void import('./thread-conflict-recovery').then(({ offerThreadConflicts }) =>
        offerThreadConflicts(thread)
      )
    }
  }
  return { delivered, clear }
}

const watching = new Set<string>()
// 长队列只保留一个低频观察者。恢复先等原提交者离开锁，绝不重发。
export function watchThreadSend(send: FirstSend) {
  const { scope, clientMessageId } = send
  if (!navigator.locks || watching.has(clientMessageId)) {
    return
  }
  watching.add(clientMessageId)
  void navigator.locks
    .request(`orca-first:${scope}`, async () => {
      const storage = nativeChatComposerDraftStorage()
      for (
        let delay = 250;
        storage.thread?.sending.get(scope) === send;
        delay = Math.min(delay * 2, 15000)
      ) {
        await storage.read(scope, () => !hasLocalChange(scope)).catch(() => undefined)
        if (
          storage.thread?.sending.get(scope) !== send ||
          (await settleThreadSend(send).catch(() => false))
        ) {
          break
        }
        await new Promise((done) => setTimeout(done, delay))
      }
    })
    .finally(() => watching.delete(clientMessageId))
}
