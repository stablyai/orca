import { structuredAgentSessionPayloadFingerprint } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { currentDraftScope } from './native-chat-launch-draft-source'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft,
  type NativeChatComposerDraft,
  type NativeChatComposerDraftOwner
} from './native-chat-composer-draft-storage'
import { readNativeChatComposerDraft } from './native-chat-composer-draft-store'
import { withNativeChatComposerDraftAddition } from './native-chat-composer-draft-addition'
import { savedForm } from './native-chat-composer-draft-saved-form'
import { hydrateNativeChatComposerDrafts } from './native-chat-composer-draft-load'
import { nativeChatComposerDraftWriteSettled } from './native-chat-composer-draft-persistence'
import {
  refusedScopes,
  nextSavedAt,
  isNativeChatMemoryOnlyDraft,
  hasLocalChange,
  installNativeChatDraftRecord,
  load,
  notifyScope,
  reconcileRestoredImageChecks,
  records,
  type NativeChatDraftPosition
} from './native-chat-composer-draft-memory'
import {
  moveNativeChatPendingAttachments,
  nativeChatPendingAttachmentSnapshot
} from '../attachments/chips/native-chat-pending-attachment-cache'
import { moveDictationDraft } from '../../dictation/dictation-composer-registry'
import { nativeChatPastedTextOperations } from '../paste/native-chat-pasted-text-reference'
import {
  moveNativeChatStagedFiles,
  reconcileNativeChatStagedDraft
} from './native-chat-draft-attachment-staging'

// 完成已提交草稿的运行时资源交接。
export function movePendingInput(from: string, to: string): void {
  moveNativeChatStagedFiles(from, to)
  if (nativeChatPendingAttachmentSnapshot(from).length) {
    moveNativeChatPendingAttachments(from, to)
  }
  moveDictationDraft(from, to)
  for (const operation of nativeChatPastedTextOperations.values()) {
    if (operation.scopeKey === from) {
      operation.scopeKey = to
    }
  }
}

// 旧建聊路径也要在两端落盘后才能移交附件、听写和选区。
export async function moveNativeChatComposerDraft(
  sourceScope: string,
  destinationScope: string,
  owner?: NativeChatComposerDraftOwner,
  position?: (
    draft: NativeChatComposerDraft,
    source: NativeChatComposerDraft
  ) => NativeChatDraftPosition
): Promise<boolean> {
  const from = currentDraftScope(sourceScope)
  const to = currentDraftScope(destinationScope)
  if (from === to) {
    return true
  }
  try {
    await hydrateNativeChatComposerDrafts()
    const storage = nativeChatComposerDraftStorage()
    const busy = () =>
      [from, to].some(
        (key) =>
          hasLocalChange(key) ||
          refusedScopes.has(key) ||
          storage.thread?.sending.has(key) ||
          storage.thread?.protectedScope(key)
      )
    if (
      !load.hydrated ||
      load.gaveUp ||
      !(await Promise.all([from, to].map(nativeChatComposerDraftWriteSettled))).every(Boolean) ||
      busy()
    ) {
      return false
    }
    const before = records.get(from)
    const previous = records.get(to)
    const unchanged = () => records.get(from) === before && records.get(to) === previous && !busy()
    const source = readNativeChatComposerDraft(from)
    const current = readNativeChatComposerDraft(to)
    let merged =
      before && (source.text || source.images.length)
        ? {
            ...current,
            ...withNativeChatComposerDraftAddition(current, source),
            ...(owner ? { owner } : {}),
            savedAt: nextSavedAt(previous?.savedAt)
          }
        : previous
    const same = storage.thread?.same
    const expectedSource = before && !isNativeChatMemoryOnlyDraft(from) ? savedForm(before) : null
    // 把交接双方和完整快照绑定到已复制稿。回执随合并稿写入，随删源一起移除。
    const stamp = (value: unknown) =>
      structuredAgentSessionPayloadFingerprint({
        method: 'draft-handoff',
        sessionId: to,
        fields: { from, source: before, owner, value }
      })
    const commit = (copy: boolean) =>
      storage.update(
        to,
        (stored, sources) => {
          if (!unchanged() || (same && !same(sources.get(from), expectedSource))) {
            throw new Error('draft_handoff_changed')
          }
          if (stored && typeof stored === 'object' && 'handoffReceipt' in stored) {
            const { handoffReceipt, ...value } = stored
            const restored = parseStoredNativeChatComposerDraft(value)
            if (!restored || handoffReceipt !== stamp(value)) {
              throw new Error('draft_handoff_changed')
            }
            // 上一次复制已提交但删源失败。复用原稿及 savedAt，不能再次追加。
            if (copy) {
              merged = restored
              return undefined
            }
            if (same && !same(value, merged ? savedForm(merged) : null)) {
              throw new Error('draft_handoff_changed')
            }
            return restored
          }
          const value = merged ? savedForm(merged) : null
          if ((!copy && value) || (same && !same(stored, previous ? savedForm(previous) : null))) {
            throw new Error('draft_handoff_changed')
          }
          return value ? { ...value, handoffReceipt: stamp(value) } : null
        },
        [from],
        [],
        { copy, adopt: unchanged }
      )
    await commit(true)
    if (!unchanged()) {
      return false
    }
    // 第二笔事务再次核对源和已提交的目标。此后新输入独立存在，绝不覆盖。
    await commit(false)
    if (merged && records.get(to) === previous) {
      installNativeChatDraftRecord(to, merged, position?.(merged, source))
      reconcileRestoredImageChecks(to, merged.images, previous?.images ?? [])
    }
    if (records.get(from) === before) {
      movePendingInput(from, to)
      reconcileNativeChatStagedDraft(to, records.get(to))
      installNativeChatDraftRecord(from)
      reconcileRestoredImageChecks(from, [])
    }
    notifyScope(from)
    notifyScope(to)
    return true
  } catch {
    return false
  }
}
