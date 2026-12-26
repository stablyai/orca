import type { RuntimeStore } from '../../../runtime/construction/runtime-store-contract'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { withSpan } from '../../../observability/tracer'
import { deleteIdleOrcaChatsAfterMs } from '../../../../shared/settings/workspace-chat-history-settings'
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
import { sweepIdleClosedNativeChats } from './idle-native-chats'
import { buildSplitTranscriptResult } from './chat-history-cleanup-telemetry-builder'
import type { ChatHistorySweepResult } from './gone-workspace-folder-groups'
import {
  sweepDeletedWorkspaceChatHistory,
  type ChatHistorySweepOptions,
  type ChatHistorySweepParts,
  type ChatHistoryTarget
} from './deleted-workspace-chat-history-sweep'

function mergeSweepResults(
  left: ChatHistorySweepResult,
  right: ChatHistorySweepResult
): ChatHistorySweepResult {
  const skipped = [...(left.skipped ?? []), ...(right.skipped ?? [])]
  return {
    deleted: left.deleted + right.deleted,
    failed: left.failed + right.failed,
    freedBytes: left.freedBytes + right.freedBytes,
    ...(skipped.length > 0 ? { skipped: [...new Set(skipped)] } : {})
  }
}

const CHAT_HISTORY_SWEEP_MINUTES = 15
const CHAT_HISTORY_SWEEP_TIMEOUT_MS = CHAT_HISTORY_SWEEP_MINUTES * 60_000

export class ChatHistorySweepTimeout extends Error {
  constructor() {
    super(`Chat history sweep timed out after ${CHAT_HISTORY_SWEEP_MINUTES} minutes.`)
    this.name = 'AbortError'
  }
}

export function runBoundedChatHistorySweep(input: {
  signal: AbortSignal
  draining: Set<Promise<unknown>>
  onDrained: () => void
  run: (signal: AbortSignal) => Promise<ChatHistorySweepParts>
}): Promise<ChatHistorySweepParts> {
  return withSpan('workspaceCleanup.chatHistory', async () => {
    if (input.draining.size > 0) {
      throw new Error('Previous chat history sweep is still stopping.')
    }
    const deadline = new AbortController()
    const signal = AbortSignal.any([input.signal, deadline.signal])
    const timer = setTimeout(
      () => deadline.abort(new ChatHistorySweepTimeout()),
      CHAT_HISTORY_SWEEP_TIMEOUT_MS
    )
    const work = input.run(signal)
    try {
      return await waitForPromiseWithSignal(work, signal)
    } finally {
      clearTimeout(timer)
      if (deadline.signal.aborted) {
        // Some filesystem calls cannot be cancelled. Keep them from stacking up on retries.
        input.draining.add(work)
        const settled = (): void => {
          input.draining.delete(work)
          input.onDrained()
        }
        void work.then(settled, settled)
      }
    }
  })
}

/** The explicit backfill / sweep against this host's real session history. */
export async function deleteChatHistoryOfDeletedWorkspaces(
  store: RuntimeStore,
  signal: AbortSignal,
  onlyOrcaChats?: ReadonlySet<string>,
  options?: ChatHistorySweepOptions
): Promise<ChatHistorySweepParts> {
  const settings = store.getSettings()
  const runDeletedWorkspaceSweep =
    Boolean(onlyOrcaChats && options?.skipIdleRetention) ||
    settings.deleteOrcaChatsWithWorkspace === true ||
    (!onlyOrcaChats && settings.deleteAgentTranscriptsWithWorkspace === true)
  const listNativeChats = onlyOrcaChats
    ? () => listHostNativeChats().filter((chat) => onlyOrcaChats.has(chat.sessionId))
    : listHostNativeChats
  const empty: ChatHistorySweepResult = { deleted: 0, failed: 0, freedBytes: 0 }
  let deletedWorkspaceParts: ChatHistorySweepParts = { transcripts: empty, orcaChats: empty }

  if (runDeletedWorkspaceSweep) {
    const references = createCodexRolloutHistoryReferencesClient(signal)
    const writerLocks = createCodexWriterLockSession()
    const reconciler = createCodexRolloutStateReconciler()
    const codexKept = createCodexRolloutDeleteKeptCounts()
    const listCodexHomes = () => listHostCodexRolloutHomes(store.getSettings())
    const now = Date.now()
    try {
      deletedWorkspaceParts = await sweepDeletedWorkspaceChatHistory({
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
        listNativeChats,
        forgetNativeChats: (chats, shouldForget) =>
          forgetHostNativeChats(chats, shouldForget, options?.orcaChatDeletion),
        isEnabled: () =>
          !onlyOrcaChats && store.getSettings().deleteAgentTranscriptsWithWorkspace === true,
        isOrcaChatsEnabled: () => store.getSettings().deleteOrcaChatsWithWorkspace === true
      })
    } finally {
      try {
        await references.save()
      } finally {
        await references.close()
      }
    }
  }

  if (
    options?.skipIdleRetention ||
    signal.aborted ||
    deleteIdleOrcaChatsAfterMs(store.getSettings()) === null
  ) {
    return deletedWorkspaceParts
  }

  const idleResult = await sweepIdleClosedNativeChats({
    store,
    signal,
    budgetEndsAt: options?.budgetEndsAt,
    resumeAfter: options?.idleResumeAfter,
    listNativeChats
  })
  return {
    ...deletedWorkspaceParts,
    orcaChats: mergeSweepResults(deletedWorkspaceParts.orcaChats, idleResult),
    ...(idleResult.idleResumeAfter ? { idleResumeAfter: idleResult.idleResumeAfter } : {})
  }
}
