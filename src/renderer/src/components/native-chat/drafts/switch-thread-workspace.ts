import {
  activateThreadTarget,
  observeRetirement,
  restoreThreadSource
} from './thread-switch-outcome'
import { markThreadTarget } from './thread-send-transactions'
import { threadDestinationDirectory, threadDestinationPosition } from './thread-draft-receipts'
import { lockThreadEditors, threadTransferFinished } from './thread-editor-lease'
import { threadHistoryVersion } from '../../sidebar/threads/thread-history-storage'
import { resolveWorkspaceDirectories } from '@/lib/workspace/paths/workspace-directory'
import { findMissingNativeChatComposerDraftImages } from './native-chat-composer-draft-image-check'
import { isAgentSessionAttachmentStorePath } from '../../../../../shared/agent-session/agent-session-attachments'
import { useAppStore } from '@/store'
import { selectFrontTab } from '@/store/slices/tabs/active-tab-selection'
import { unsentThread } from '@/lib/agent-session/unsent-thread'
import { waitForThreadTab } from '@/lib/agent-session/structured-agent-session-tab-activation'
import { getResolvedExecutionHostIdForWorktree } from '@/lib/workspace/ownership/resolved-worktree-execution-host'
import { retireThreadHistory } from '../../sidebar/threads/thread-record'
import { writerForProfile } from '../../sidebar/threads/thread-history-writer'
import { createStructuredAgentSessionOperationId } from '../../../../../shared/agent-session/lifecycle/operations/structured-agent-session-mutation'
import { createOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { createNonSecureContextUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'
import {
  nativeChatComposerDraftStorage,
  parseStoredNativeChatComposerDraft
} from './native-chat-composer-draft-storage'
import {
  hasLocalChange,
  load,
  records,
  refusedScopes,
  submissions,
  installNativeChatDraftRecord,
  notifyScope,
  nextSavedAt
} from './native-chat-composer-draft-memory'
import { nativeChatComposerDraftWriteSettled } from './native-chat-composer-draft-persistence'
import { savedForm } from './native-chat-composer-draft-saved-form'
import { structuredAgentSessionDraftScopeKey as scope } from './native-chat-draft-scope'
import { nativeChatPendingAttachmentSnapshot } from '../attachments/chips/native-chat-pending-attachment-cache'
import { readNativeChatReplyTarget } from '../composer/reply/native-chat-reply-target'
import { nativeChatPastedTextOperations } from '../paste/native-chat-pasted-text-reference'
import {
  getNativeChatStagedFilePaths,
  stageNativeChatDraftFile,
  detachNativeChatStagedFiles,
  noteRestoredNativeChatDraft
} from './native-chat-draft-attachment-staging'
import { snapshotNativeChatComposerDraftJournal } from './native-chat-composer-draft-journal'
import type { ThreadTransfer } from './native-chat-thread-transfer'

const switching = new Set<string>()
// 合并当前窗口和持久化的操作占用。
export function threadDraftBusy(key: string) {
  const thread = nativeChatComposerDraftStorage().thread
  return switching.has(key) || Boolean(thread?.protectedScope(key) || thread?.sending.has(key))
}
// 未写完的输入和临时附件不能迁移。
function unsettled(key: string) {
  return !!(
    hasLocalChange(key) ||
    refusedScopes.has(key) ||
    submissions.get(key)?.size ||
    nativeChatPendingAttachmentSnapshot(key).length ||
    readNativeChatReplyTarget(key) ||
    Array.from(nativeChatPastedTextOperations.values()).some((item) => item.scopeKey === key) ||
    snapshotNativeChatComposerDraftJournal().some((entry) => entry.scopeKey === key)
  )
}
// 切换只复制完整、已落盘的草稿，未完成的粘贴和无法恢复的附件原地保留。
export async function switchThreadWorkspace(
  sessionId: string,
  workspaceId: string,
  selection?: { from: number; to: number }
) {
  const state = useAppStore.getState()
  const profile = state.activeOrcaProfileId
  const front = selectFrontTab(state)
  const current = front?.worktreeId
  if (current === workspaceId) {
    return
  }
  const workspace = state.getKnownWorktreeById(workspaceId, 'local')
  const directories = resolveWorkspaceDirectories(state, workspaceId, 'local')
  const cwd = directories?.taskFolderRoot ?? directories?.worktreePath
  const storage = nativeChatComposerDraftStorage()
  const thread = storage.thread
  const from = scope(sessionId)
  const fail = () => new Error('thread_transfer_failed')
  if (
    !thread ||
    !profile ||
    !workspace ||
    !cwd ||
    !current ||
    front?.entityId !== sessionId ||
    !load.hydrated ||
    load.gaveUp ||
    threadDraftBusy(from) ||
    !navigator.locks
  ) {
    throw fail()
  }
  const targetId = createOrcaSessionId(createNonSecureContextUuid)
  const operation = createStructuredAgentSessionOperationId(createNonSecureContextUuid)
  const to = scope(targetId)
  const ids = { sessionId, targetId, operation }
  const check = () => {
    const live = useAppStore.getState()
    const target = live.getKnownWorktreeById(workspaceId, 'local')
    if (
      live.activeOrcaProfileId !== profile ||
      selectFrontTab(live)?.id !== front.id ||
      !target ||
      target.path !== workspace.path ||
      threadDestinationDirectory(target) !== cwd ||
      target.instanceId !== workspace.instanceId ||
      target.botOwner ||
      target.orchestrationProvenance ||
      target.isArchived ||
      target.isBare ||
      getResolvedExecutionHostIdForWorktree(live, workspaceId) !== 'local' ||
      unsettled(from) ||
      unsettled(to)
    ) {
      throw fail()
    }
  }
  const adopt = (key: string) => !hasLocalChange(key)
  let reconcile = false
  switching.add(from)
  switching.add(to)
  try {
    const initial = records.get(from)
    await lockThreadEditors(from, to, async () => {
      if (
        records.get(from) !== initial ||
        !(await nativeChatComposerDraftWriteSettled(from)) ||
        !(await nativeChatComposerDraftWriteSettled(to))
      ) {
        throw fail()
      }
      check()
      const record = records.get(from)
      if (record !== initial) {
        throw fail()
      }
      const source = record ? savedForm(record) : null
      if (
        records.has(to) ||
        (record?.text ?? '') !== (source?.text ?? '') ||
        source?.images.some((image) => image.connectionId || !image.path || image.unavailableName)
      ) {
        throw fail()
      }
      const target = source
        ? {
            ...source,
            owner: { workspaceId, executionHostId: 'local' as const },
            savedAt: nextSavedAt(source.savedAt)
          }
        : null
      const fromRevision = thread.versionOf(from)
      const toRevision = thread.versionOf(to)
      await writerForProfile(profile).flush()
      const input: ThreadTransfer = {
        id: operation,
        fromRevision,
        toRevision,
        history: await threadHistoryVersion(profile, current, sessionId),
        from,
        to,
        source,
        target,
        profile,
        workspace: current
      }
      const paths = getNativeChatStagedFilePaths(from)
      const attachments = [...paths, ...Object.values(source?.pastedTextFiles ?? {})]
      if (
        source?.images.some((item) => isAgentSessionAttachmentStorePath(item.path)) ||
        (source && (await findMissingNativeChatComposerDraftImages(source.images)).size) ||
        !(
          await Promise.all(attachments.map((filePath) => window.api.fs.pathExists({ filePath })))
        ).every(Boolean)
      ) {
        throw fail()
      }
      let reserved = false

      try {
        const inspected = await unsentThread({ action: 'inspect', sessionId })
        if (!inspected.eligible || inspected.workspaceId !== current) {
          throw fail()
        }
        check()
        await thread.transfer('reserve', input, adopt)
        reserved = true
        markThreadTarget(to)
        const created = await unsentThread({
          action: 'prepare',
          ...ids,
          workspaceId,
          path: cwd
        })
        if (!created.eligible || !created.tabId) {
          throw fail()
        }
        check()
        for (const path of paths) {
          stageNativeChatDraftFile(to, path)
        }
        await thread.transfer('copy', input, adopt)
        if (target) {
          noteRestoredNativeChatDraft(to, target)
          installNativeChatDraftRecord(
            to,
            target,
            threadDestinationPosition(created.tabId, selection)
          )
          notifyScope(to)
        }
        const tab = await waitForThreadTab(workspaceId, targetId)
        const restored = parseStoredNativeChatComposerDraft(await storage.read(to))
        if (
          !tab ||
          tab.id !== created.tabId ||
          records.get(from) !== record ||
          !thread.same(restored, target)
        ) {
          throw fail()
        }
        check()
        await activateThreadTarget(workspaceId, targetId, tab.id)
        if (
          selectFrontTab(useAppStore.getState())?.id !== tab.id ||
          useAppStore.getState().activeOrcaProfileId !== profile
        ) {
          throw fail()
        }
        const clean = () => !unsettled(from) && !unsettled(to) && records.get(from) === record
        const active = () =>
          selectFrontTab(useAppStore.getState())?.id === tab.id &&
          useAppStore.getState().activeOrcaProfileId === profile &&
          clean()
        if (!active()) {
          throw fail()
        }
        await thread.transfer('activate', input, adopt)
        if (!active()) {
          throw fail()
        }
        const hidden = await observeRetirement(
          () => unsentThread({ action: 'retire', ...ids }),
          active,
          () => restoreThreadSource(current, sessionId, front.id)
        )
        // 宿主已收起后切页仅影响焦点。历史或草稿事务异常必须留下回执重试。
        reconcile = hidden !== false
        if (!hidden) {
          throw fail()
        }
        if (
          !(await retireThreadHistory(profile, current, sessionId, input.history, operation)) ||
          !clean()
        ) {
          reconcile = false
          throw fail()
        }
        await thread.transfer('retire', input, adopt)
        reserved = false
        reconcile = false
        if (records.get(from) === record) {
          detachNativeChatStagedFiles(from)
          installNativeChatDraftRecord(from)
          notifyScope(from)
        }
      } finally {
        if (reserved && !reconcile) {
          await unsentThread({ action: 'release', ...ids }).catch(() => null)
          await thread.transfer('release', input, adopt)
        }
      }
    })
  } finally {
    switching.delete(from)
    switching.delete(to)
    if (reconcile) {
      void import('./recover-thread-transfer').then(({ recoverThreadTransfers }) =>
        recoverThreadTransfers(storage)
      )
    }
    threadTransferFinished(targetId)
    notifyScope(from)
    notifyScope(to)
  }
}
