import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { deleteHostAiVaultSessionsPermanently } from '../../../ai-vault/deletion/host-session-delete'
import {
  createCodexRolloutDeleteKeptCounts,
  deleteCodexRolloutsPermanently
} from '../../../codex/history/cleanup/codex-rollout-permanent-delete'
import { listHostCodexRolloutHomes } from '../../../codex/history/cleanup/codex-host-rollout-homes'
import { createCodexRolloutHistoryReferencesClient } from '../../../codex/history/cleanup/codex-rollout-history-references-client'
import {
  createCodexWriterLockSession,
  prepareCodexRolloutWriterLocks
} from '../../../codex/history/cleanup/codex-rollout-writer-lock'
import { createCodexRolloutStateReconciler } from '../../../codex/history/cleanup/codex-rollout-state-reconciliation'
import { createHostChatHistorySessionLister } from '../../../codex/history/cleanup/codex-archived-rollout-discovery'
import { forgetHostNativeChats, listHostNativeChats } from './deleted-workspace-native-chats'
import { buildSplitTranscriptResult } from './chat-history-cleanup-telemetry-builder'
import type { ChatHistorySweepResult } from './gone-workspace-folder-groups'
import {
  sweepDeletedWorkspaceChatHistory,
  type ChatHistorySweepOptions,
  type ChatHistorySweepParts,
  type ChatHistoryTarget
} from './deleted-workspace-chat-history-sweep'

/** The explicit backfill / sweep against this host's real session history. */
export function deleteChatHistoryOfDeletedWorkspaces(
  store: RuntimeStore,
  signal: AbortSignal,
  onlyOrcaChats?: ReadonlySet<string>,
  options?: ChatHistorySweepOptions
): Promise<ChatHistorySweepParts> {
  const references = createCodexRolloutHistoryReferencesClient(signal)
  const writerLocks = createCodexWriterLockSession()
  const reconciler = createCodexRolloutStateReconciler()
  const codexKept = createCodexRolloutDeleteKeptCounts()
  const listCodexHomes = () => listHostCodexRolloutHomes(store.getSettings())
  const now = Date.now()
  return sweepDeletedWorkspaceChatHistory({
    store,
    now,
    signal,
    ...options,
    nativeBudgetEndsAt: onlyOrcaChats ? options?.budgetEndsAt : undefined,
    codexKept,
    prepareTargets: (targets) =>
      prepareCodexRolloutWriterLocks(writerLocks, targets, listCodexHomes, signal),
    listSessions: createHostChatHistorySessionLister(listCodexHomes, now),
    deleteSessions: async (targets, shouldDelete, stillGone) => {
      const isCodex = (target: ChatHistoryTarget): boolean => target.agent === 'codex'
      const others = targets.filter((target) => !isCodex(target))
      const codex = targets.filter(isCodex)
      const empty: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
      const swept =
        others.length > 0
          ? await deleteHostAiVaultSessionsPermanently(others, shouldDelete, signal)
          : empty
      const rollouts =
        codex.length > 0
          ? await deleteCodexRolloutsPermanently(
              codex,
              shouldDelete,
              listCodexHomes,
              references,
              stillGone,
              { referenceScope: 'backfill', writerLocks, reconciler, kept: codexKept, signal }
            )
          : empty
      return buildSplitTranscriptResult(others.length, swept, codex.length, rollouts)
    },
    listNativeChats: onlyOrcaChats
      ? () => listHostNativeChats().filter((chat) => onlyOrcaChats.has(chat.sessionId))
      : listHostNativeChats,
    forgetNativeChats: (chats, shouldForget) =>
      forgetHostNativeChats(chats, shouldForget, options?.orcaChatDeletion),
    isEnabled: () =>
      !onlyOrcaChats && store.getSettings().deleteAgentTranscriptsWithWorkspace === true,
    isOrcaChatsEnabled: () => store.getSettings().deleteOrcaChatsWithWorkspace === true
  }).finally(async () => {
    try {
      await references.save()
    } finally {
      await references.close()
    }
  })
}
