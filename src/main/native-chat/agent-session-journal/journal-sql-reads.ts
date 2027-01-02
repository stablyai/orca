import { journalReaderSharesMemory } from './sql-reader/journal-sql-reader-spawn'
import type { JournalSqlPointRead, JournalSqlPointReadResult } from './journal-sql-point-read'
import type { JournalSqlReaderPool } from './journal-sql-reader-pool'
import type { AgentJournalRenderItem } from '#shared/agent-session/journal/agent-session-journal-types'
import type {
  JournalInputAnswer,
  JournalInputRead,
  JournalInputReader
} from './input-order/journal-input-reads'
import type { JournalSqlReads } from './journal-sql-reads-types'
import type { JournalItemKindsSelection } from './journal-reads'
import { withJournalSqlFindReads } from './find/journal-find-reads'
import { journalKeyBatches } from './history/journal-key-batches'
import { collectJournalHistoryItems } from './history/journal-history-items'

export type { JournalSqlReads } from './journal-sql-reads-types'

const VISIT_PAGE = 256

type PointKind = JournalSqlPointReadResult['kind']

function answered<K extends PointKind>(
  result: JournalSqlPointReadResult,
  kind: K
): result is Extract<JournalSqlPointReadResult, { kind: K }> {
  return result.kind === kind
}

/** Each read is one WAL snapshot on a reader worker; nothing about the chat is retained here. */
export function journalSqlReads(
  readers: Pick<JournalSqlReaderPool, 'point'>,
  sessionId: string
): JournalSqlReads {
  const read = async <K extends PointKind>(
    operation: JournalSqlPointRead['operation'] & { kind: K },
    options?: { signal?: AbortSignal }
  ): Promise<Extract<JournalSqlPointReadResult, { kind: K }>> => {
    options?.signal?.throwIfAborted()
    const result = await readers.point({ sessionId, operation }, options)
    if (!answered(result, operation.kind)) {
      throw new Error(`journal reader answered ${result.kind} for ${operation.kind}`)
    }
    return result
  }
  const metadata = (signal?: AbortSignal) => read({ kind: 'metadata' }, { signal })
  const input: JournalInputReader = async <K extends JournalInputRead['kind']>(
    operation: Extract<JournalInputRead, { kind: K }>
  ) => {
    const { result } = await read({ kind: 'input-read', operation })
    if (result.kind !== operation.kind) {
      throw new Error(`journal input reader answered ${result.kind} for ${operation.kind}`)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the named procedure returns its matching discriminant, checked above.
    return result as JournalInputAnswer<K>
  }
  const item = async (itemId: string) => (await read({ kind: 'item', itemId })).item
  const turnAttributions: JournalSqlReads['turnAttributions'] = async (turnIds, through) =>
    (await read({ kind: 'turn-attribution', turnIds, through })).attributions
  const provenance = async (id: string) =>
    (await read({ kind: 'item-provenance', itemId: id })).provenance
  return withJournalSqlFindReads(readers, sessionId, {
    mailObservation: async (attempt) =>
      (await read({ kind: 'mail-observation', attempt })).observation,
    forkBoundary: async (itemId, inheritedAnchor, compareSubmissions) =>
      (await read({ kind: 'fork-boundary', itemId, inheritedAnchor, compareSubmissions })).boundary,
    savedContent: async () => (await read({ kind: 'saved-content' })).content,
    conversationOutline: async (budgetBytes) =>
      (await read({ kind: 'conversation-outline', budgetBytes })).outline,
    requestFailure: async (requestKind, id) =>
      (await read({ kind: 'request-failure', requestKind, id })).snapshot,
    runningRequest: async (stopSettle, exit) =>
      (await read({ kind: 'running-request', stopSettle, exit })).request,
    rewindTarget: async (itemId) => (await read({ kind: 'rewind-target', itemId })).target,
    rewindCut: async (target) => (await read({ kind: 'rewind-cut', target })).cut,
    namingPrompt: async (hostStartedAt) =>
      (await read({ kind: 'naming-prompt', hostStartedAt })).prompt,
    automationRun: async (messageId, inputIds) =>
      (await read({ kind: 'automation-run', messageId, inputIds })).snapshot,
    turnContinuation: async (turnItemIds) =>
      (await read({ kind: 'turn-continuation', turnItemIds })).submission,
    botMemorySources: async (after) => (await read({ kind: 'bot-memory-sources', after })).sources,
    botAsks: async (limit) => (await read({ kind: 'bot-asks', limit })).asks,
    automationResultNotes: async () => (await read({ kind: 'automation-result-notes' })).snapshot,
    operationWindow: async (anchors, options) =>
      (await read({ kind: 'operation-window', anchors }, options)).window,
    turnAttribution: async (turnId, through) => (await turnAttributions([turnId], through))[0]!,
    turnAttributions,
    turnAnswersConversation: async (turnId, conversation) =>
      (await read({ kind: 'turn-answers-conversation', turnId, conversation })).answered,
    promptItem: async (end) => (await read({ kind: 'prompt-item', end })).item,
    latestTaskList: async () => (await read({ kind: 'latest-task-list' })).list,
    runMentions: async (runId) => {
      const { items, sent } = await read({ kind: 'run-mentions', runId })
      return { items, sent }
    },
    turnRanSince: async (openedAt) => (await read({ kind: 'turn-ran-since', openedAt })).ran,
    usageLimitedWorkflows: async () => (await read({ kind: 'usage-limited-workflows' })).runs,
    latestPersonAcceptedAt: async () => (await read({ kind: 'latest-person-accepted-at' })).at,
    endedTurnCount: async () => (await read({ kind: 'ended-turn-count' })).count,
    sendFingerprints: async () => (await read({ kind: 'send-fingerprints' })).sends,
    operationSent: async (operationId) =>
      (await read({ kind: 'operation-sent', operationId })).sent,
    acceptedSendOfRow: async (itemId) =>
      (await read({ kind: 'accepted-send-of-row', itemId })).submission,
    historySourceItems: async (clientMessageIds) => {
      const items: AgentJournalRenderItem[] = []
      for (let offset = 0; offset < clientMessageIds.length; offset += 128) {
        const chunk = clientMessageIds.slice(offset, offset + 128)
        items.push(...(await read({ kind: 'history-source-items', clientMessageIds: chunk })).items)
      }
      return items
    },
    codexReplies: async (input, signal) => {
      // Dispatched reads keep a worker and its admission ticket until the reply arrives.
      if (!signal || !journalReaderSharesMemory()) {
        return (await read({ kind: 'codex-replies', input }, { signal })).order
      }
      const cancelled = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT))
      const stop = () => Atomics.store(cancelled, 0, 1)
      signal.addEventListener('abort', stop, { once: true })
      try {
        return (await read({ kind: 'codex-replies', input: { ...input, cancelled } }, { signal }))
          .order
      } finally {
        signal.removeEventListener('abort', stop)
      }
    },
    codexHistory: async (input, signal) =>
      (await read({ kind: 'codex-history', ...input }, { signal })).history,
    piHistory: async (lineage, signal) =>
      (await read({ kind: 'pi-history', lineage: [...lineage] }, { signal })).history,
    claudeHistoryHead: async (sessionId, signal) =>
      (await read({ kind: 'claude-history-head', sessionId }, { signal })).head,
    acpHistory: async (input) => (await read({ kind: 'acp-history', ...input })).history,
    acpHistoryRows: async (itemIds) => (await read({ kind: 'acp-history-rows', itemIds })).rows,
    acpHistoryItems: async (itemIds) => {
      const { items, canonical, consumed } = await read({ kind: 'acp-history-items', itemIds })
      return { items, canonical, consumed }
    },
    acpBackgroundTasks: async (input) =>
      (await read({ kind: 'acp-background-tasks', ...input })).items,
    hasProviderTurn: async (namespace, sinceFence) =>
      (
        await read({
          kind: 'provider-turn-in-namespace',
          namespace,
          ...(sinceFence !== undefined ? { sinceFence } : {})
        })
      ).present,
    savedItemIds: async (itemIds) => (await read({ kind: 'saved-item-ids', itemIds })).itemIds,
    forkMarkerGroup: async (boundary, previousSequence) =>
      (await read({ kind: 'fork-marker-group', boundary, previousSequence })).snapshot,
    projectedStopNotes: async (afterOrdinal = -1, limit = 128) =>
      read({ kind: 'projected-stop-notes', afterOrdinal, limit }),
    generation: async (input = {}) => (await read({ kind: 'generation', input })).generation,
    work: async (input, options) => (await read({ kind: 'work', input }, options)).answer,
    observer: async (input, options) =>
      (await read({ kind: 'observer', input }, options)).observation,
    latestStop: async () => (await read({ kind: 'latest-stop' })).stop,
    latestAcceptedSendUnopened: async () =>
      (await read({ kind: 'accepted-send-unopened' })).unopened,
    sendContextRetained: async (operationId, fence) =>
      (await read({ kind: 'send-context-retained', operationId, fence })).check,
    turnWasRemoved: async (turnId) => (await read({ kind: 'turn-removed', turnId })).removed,
    queue: async (operation, options) => (await read({ kind: 'queue', operation }, options)).result,
    statusIndicators: async (input) =>
      (await read({ kind: 'status-indicators', input })).indicators,
    statusState: async (currentFence) =>
      (await read({ kind: 'status-state', currentFence })).status,
    input,
    terminalUsageLimitStatus: async (turnItemId) =>
      (await read({ kind: 'terminal-usage-limit-status', turnItemId })).status,
    usageLimitCut: async ({ switchingFrom, ...options } = {}) =>
      (await read({ kind: 'usage-limit-cut', switchingFrom }, options)).cut,
    usageLimitSweepCut: async (options) =>
      (await read({ kind: 'usage-limit-sweep-cut' }, options)).cut,
    usageLimitCutBounded: (maxRows, options) =>
      read({ kind: 'usage-limit-cut-bounded', maxRows }, options),
    orcaStopCut: async () => (await read({ kind: 'orca-stop-cut' })).cut,
    pendingSubmissions: async () => (await input({ kind: 'pending-submissions' })).submissions,
    newestTurn: async () => (await input({ kind: 'newest-turn' })).turn,
    namedTurn: async (turnId) => (await read({ kind: 'named-turn', turnId })).turn,
    messageOptions: async (clientMessageId) =>
      (await read({ kind: 'message-options', clientMessageId })).options,
    continuationTranscript: async (input) =>
      (await read({ kind: 'continuation-transcript', input })).transcript,
    continuationContext: async (boundary, signal) =>
      (await read({ kind: 'continuation-context', boundary }, { signal })).context,
    continuationExcerpts: async (epoch, parts, signal) =>
      (await read({ kind: 'continuation-excerpts', epoch, parts }, { signal })).excerpts,
    continuationSpill: async (spill) => (await read({ kind: 'continuation-spill', spill })).bytes,
    restartCut: async () => (await read({ kind: 'restart-cut' })).cut,
    latestPrompt: async () => (await read({ kind: 'latest-prompt' })).prompt,
    restartProgress: async (cursor) => (await read({ kind: 'restart-progress', cursor })).progress,
    claudeUpdate: async () => (await read({ kind: 'claude-update' })).target,
    outgrownChild: async (input) => (await read({ kind: 'outgrown-child', input })).child,
    executionOutputMatches: async (probe, signal) =>
      (await read({ kind: 'execution-output-matches', probe }, { signal })).matchedIndices,
    contextFloor: async () => (await read({ kind: 'context-floor' })).floor,
    cursor: async () => (await metadata()).cursor,
    physicalCursor: async (signal) => (await metadata(signal)).physicalCursor,
    lastActivityAt: async () => (await metadata()).lastActivityAt,
    historyOrigin: async (signal) => (await metadata(signal)).historyOrigin,
    item,
    itemDetail: async (itemId) => (await read({ kind: 'item-detail', itemId })).item,
    itemLaunchAccount: async (itemId) =>
      (await read({ kind: 'item-launch-account', itemId })).account,
    itemBody: async (itemId) => (await item(itemId))?.body ?? null,
    itemFence: async (itemId) => {
      const { executionOwner, ownerFence } = await provenance(itemId)
      return executionOwner ?? ownerFence
    },
    itemProvenance: provenance,
    hasRecordedItem: async (itemId) => (await read({ kind: 'has-recorded-item', itemId })).recorded,
    hasItems: async (signal) => (await read({ kind: 'has-items' }, { signal })).hasItems,
    presentationRemoved: async (itemId) =>
      (await read({ kind: 'presentation-removed', itemId })).removed,
    canonicalItemId: async (itemId) => (await read({ kind: 'canonical-item-id', itemId })).itemId,
    canonicalItemIds: async (itemIds) =>
      (await read({ kind: 'canonical-item-ids', itemIds })).items,
    historyItems: (itemIds, options = {}) =>
      collectJournalHistoryItems(itemIds, options, async (request, signal) => {
        const { items, bytes } = await read({ kind: 'history-items', ...request }, { signal })
        return { items, bytes }
      }),
    hasClaudeHistoryItems: async (itemIds, blockPrefixes, signal) => {
      for (const [prefixes, values] of [
        [false, itemIds],
        [true, blockPrefixes]
      ] as const) {
        for (const keys of journalKeyBatches(values)) {
          if (
            (await read({ kind: 'has-claude-history-items', keys, prefixes }, { signal })).found
          ) {
            return true
          }
        }
      }
      return false
    },
    claudeHistoryPrompts: async (sessionId, uuids, signal) =>
      (await read({ kind: 'claude-history-prompts', sessionId, uuids }, { signal })).prompts,
    handoffCarrier: (clientMessageId) => read({ kind: 'handoff-carrier', clientMessageId }),
    submission: async (clientMessageId) =>
      (await read({ kind: 'submission', clientMessageId })).submission,
    submissionBody: async (clientMessageId, options) =>
      (
        await read({
          kind: 'submission-body',
          clientMessageId,
          ...(options?.family ? { family: true } : {})
        })
      ).body,
    receiptFor: async (clientMessageId) =>
      (await read({ kind: 'acceptance', clientMessageId })).receipt,
    lastProviderActivityAt: async (fence) => (await read({ kind: 'provider-activity', fence })).at,
    runningTurn: async (options) =>
      (await read({ kind: 'running-turn', root: options?.root }, options)).running,
    threadGoalSource: async () => (await read({ kind: 'thread-goal-source' })).source,
    claudeSnapshot: async () => (await read({ kind: 'claude-snapshot' })).snapshot,
    optionsContext: async (includeUsage) =>
      (await read({ kind: 'options-context', includeUsage })).context,
    visitItems: async (filter, visit) => {
      const { signal, running, agentId } = filter
      const selection: JournalItemKindsSelection =
        filter.outputs === 'preview'
          ? { kinds: filter.kinds, outputs: filter.outputs }
          : { kinds: filter.kinds }
      for (let afterOrdinal = -1; ;) {
        const page = await read(
          {
            kind: 'items-by-kind',
            ...selection,
            afterOrdinal,
            limit: VISIT_PAGE,
            ...(running ? { running: true } : {}),
            ...(agentId !== undefined ? { agentId } : {})
          },
          { signal }
        )
        signal?.throwIfAborted()
        for (const entry of page.items) {
          visit(entry.itemId, entry.sequence, entry.body, entry, entry)
        }
        if (page.nextOrdinal === null) {
          return
        }
        afterOrdinal = page.nextOrdinal
      }
    }
  })
}

/** Whether the agent accepted a person's send after `at`. */
export async function personSentAfter(reads: JournalSqlReads, at: number): Promise<boolean> {
  const sentAt = await reads.latestPersonAcceptedAt()
  return sentAt !== null && sentAt > at
}
