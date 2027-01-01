import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { readCodexJournalRecord } from '../journal/codex-structured-journal-translation-values'
import {
  codexItemIdentity,
  readCodexThreadItem,
  type CodexThreadItem
} from '../items/codex-thread-item-identity'
import { CodexTurnOrdinals } from '../journal/codex-turn-ordinals'
import type { AgentJournalItemIdentity } from '#shared/agent-session/journal/agent-session-journal-identity'
import { waitForPromiseWithSignal } from '#shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  continuedOutsideNotice,
  runHistoryCatchUp,
  StaleHistoryError
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
import type { KeptCodexHelperLeads } from './codex-kept-reopen'
import { helperLimit, readWindow } from '../../history/journal-views/codex-history-import-limit'
import { DEFAULT_CODEX_REQUEST_TIMEOUT_MS } from '../../app-server/codex-app-server-connection'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import { createCodexHistoryImportPlan } from '../../history/journal-views/codex-history-import-plan'
import {
  discoverCodexHistory,
  loadCodexHistory,
  loadCodexReceiptHistory,
  selectCodexHistoryTurn,
  codexTurnStarts
} from './codex-structured-thread-history-pages'
import { readCodexHistoryJournalView as viewOf } from '../../history/journal-views/codex-history-journal-view'
import {
  withStructuredHistoryInvocation,
  type StructuredHistoryInvocationOwner
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-invocation'
import type { CodexHistoryHelper } from '../../history/journal-views/codex-history-helper-import'
import { announceCodexSpawns } from '../background-work/codex-subagent-activity'
import { spawnOf } from './codex-kept-spawns'

/** Catch-up failures do not fail open; abandoned invocations cannot write. False: it was skipped. */
export async function catchUpCodexThread(input: {
  connection: Pick<CodexAppServerConnection, 'request' | 'relay'>
  threadId: string
  lineageThreadIds?: readonly string[]
  /** The copy whose turns these are, while they are still saved as `threadId`'s. */
  readThreadId?: string
  returnedTurns?: readonly unknown[]
  paginate?: boolean
  /** The server kept running since the chat last saw it: its running turns are still running. */
  liveTurns?: boolean
  /** A helper's thread, rebuilt as the chat's own is: its rows carry its producer linkage. */
  helper?: CodexHistoryHelper
  /** Each spawn the imported turns announce, with the thread that announced it. */
  onSpawn?: (childThreadId: string, turnId: string, item: CodexThreadItem) => void
  /** Every turn Codex's history lists for the thread (a child's inherited turns come from here). */
  onTurnIds?: (turnIds: readonly string[], starts: ReadonlyMap<string, number>) => void
  /** Subagents whose saved card still reads working (the chat's own view only). */
  onHelperCards?: (cards: Omit<KeptCodexHelperLeads, 'spawned'>) => void
  subagentExecutions?: CodexSubagentExecutions
  sessionId: string
  sink: StructuredAgentSessionEventSink
  signal?: AbortSignal
  assertCurrent?: () => void
  timeoutMs?: number
  logger?: StructuredAgentSessionLogger
  onReceipt?: (
    clientMessageId: string,
    providerIdentity: AgentJournalItemIdentity
  ) => void | Promise<void>
}): Promise<boolean> {
  const { connection, threadId, helper, onHelperCards } = input
  const rebuild = input.onSpawn !== undefined
  const relay = onHelperCards && connection.relay
  let limit: ReturnType<typeof helperLimit> | undefined
  let receiptsRead = false
  const readHistoryView = (
    history: Parameters<typeof viewOf>[0],
    signal: AbortSignal,
    withCards: boolean,
    workingHelpers?: ReadonlyMap<string, string | null>,
    withRelay?: CodexAppServerConnection['relay']
  ) =>
    viewOf(history, threadId, signal, !!helper, withCards, rebuild, workingHelpers, {
      relay: withRelay,
      lineageThreadIds: input.lineageThreadIds
    })
  const outcome = await runHistoryCatchUp({
    agentName: 'Codex',
    scope: 'codex-thread-catch-up',
    sessionId: input.sessionId,
    sink: input.sink,
    ...(input.signal ? { signal: input.signal } : {}),
    ...(input.assertCurrent ? { assertCurrent: input.assertCurrent } : {}),
    timeoutMs: input.timeoutMs ?? DEFAULT_CODEX_REQUEST_TIMEOUT_MS,
    ...(input.logger ? { logger: input.logger } : {}),
    readView: (history, signal) =>
      readHistoryView(history, signal, !!onHelperCards, undefined, relay),
    prepare: async ({ view: readView, history, signal, deadline, check, yieldTurn, warn }) => {
      limit = undefined
      const view = await readView()
      if (view.workingHelpers) {
        input.onHelperCards?.({
          working: view.workingHelpers,
          runs: view.workingRuns,
          hadHelpers: view.hadHelpers === true,
          settled: view.settledHelpers ?? new Set(),
          queued: view.helperQueue
        })
      }
      limit = helper && helperLimit(threadId, view, warn, check, helper, history.reads)
      const read = readWindow(!!helper, {
        onSummary: limit?.onSummary,
        connection,
        threadId: input.readThreadId ?? threadId,
        signal,
        deadline,
        check,
        onSavedTurn: (turnId: string) => {
          staging.completeTurn()
          for (const { id, label } of view.spawns?.get(turnId) ?? []) {
            input.onSpawn?.(id, turnId, { ...spawnOf(threadId, id, label).item, replayed: true })
          }
        }
      })
      const unresolved = new Set(view.unresolvedIds)
      const settle = async (id: string, identity: AgentJournalItemIdentity) => {
        check()
        if (
          input.sink.journalHistory?.() !== history ||
          (await history.reads.physicalCursor()).epoch !== view.epoch
        ) {
          throw new StaleHistoryError()
        }
        check()
        await waitForPromiseWithSignal(Promise.resolve(input.onReceipt?.(id, identity)), signal)
        check()
      }
      const confirmReceipts = async (turn: Record<string, unknown>) => {
        check()
        if (!unresolved.size) {
          return
        }
        const ordinals = new CodexTurnOrdinals()
        for (const value of Array.isArray(turn.items) ? turn.items : []) {
          check()
          const item = readCodexThreadItem(value)
          if (!item || typeof turn.id !== 'string') {
            continue
          }
          const providerIdentity = codexItemIdentity({
            threadId: input.threadId,
            turnId: turn.id,
            item,
            ordinals,
            historyImport: true
          })
          if (
            item.type === 'userMessage' &&
            typeof item.clientId === 'string' &&
            unresolved.delete(item.clientId)
          ) {
            await settle(item.clientId, providerIdentity)
            if (!unresolved.size) {
              return
            }
          }
        }
      }
      const returned: Record<string, unknown>[] = []
      const seen = new Set<string>()
      for (const raw of input.returnedTurns ?? []) {
        check()
        const turn = readCodexJournalRecord(raw)
        if (typeof turn.id !== 'string' || !turn.id) {
          continue
        }
        if (seen.has(turn.id)) {
          throw new Error('repeated-turn')
        }
        seen.add(turn.id)
        returned.push(turn)
      }
      for (const turn of returned) {
        await confirmReceipts(turn)
        await yieldTurn()
      }
      const paginate = input.paginate !== false
      const readReceipts = paginate && unresolved.size > 0 && !receiptsRead
      for await (const turn of readReceipts ? loadCodexReceiptHistory(read) : []) {
        await confirmReceipts(turn)
        await yieldTurn()
        if (!unresolved.size) {
          break
        }
      }
      // A stale settle above still rescans; a finished scan need not repeat.
      receiptsRead ||= readReceipts
      const settled = unresolved.size !== view.unresolvedIds?.size
      if (!helper && (settled || history.cursor().sequence !== view.physicalCursor.sequence)) {
        Object.assign(view, await readHistoryView(history, signal, false, view.workingHelpers))
      }
      // A helper spawned with its parent's context lists the parent's turns too: they aren't its own.
      if (input.helper?.inherited?.size) {
        view.covered = new Set([...(view.covered ?? []), ...input.helper.inherited])
      }
      const expectedCursor = view.physicalCursor
      const missing = paginate
        ? await discoverCodexHistory(read, view, !!helper).catch(limit?.recover)
        : {
            pages: [],
            order: [...seen],
            starts: codexTurnStarts(returned),
            rewound: view.latest !== null && !seen.has(view.latest)
          }
      if ('settlementId' in missing) {
        return missing
      }
      const deferred = await limit?.afterDiscovery(missing, returned, read.deadline)
      if (!limit || missing.pages.length) {
        const turnIds = helper ? [...new Set([...view.known, ...missing.order])] : missing.order
        input.onTurnIds?.(turnIds, missing.starts)
      }
      if (deferred) {
        return deferred
      }
      const order = new Map(missing.order.map((id, index) => [id, index]))
      const staging = createCodexHistoryImportPlan({
        sessionId: input.sessionId,
        threadId: input.threadId,
        ...(view.turnThreads ? { turnThreads: view.turnThreads } : {}),
        epoch: history.cursor().epoch,
        signal,
        reads: history.reads,
        nativePromptKeys: view.nativePromptKeys,
        unfinishedImport: view.unfinishedImport,
        subagentExecutions: input.subagentExecutions,
        outsideNotice:
          view.hasRows && !input.helper && (!view.endedOutside || missing.rewound)
            ? continuedOutsideNotice(missing.rewound)
            : undefined,
        liveTurns: input.liveTurns === true,
        helper: input.helper && { ...input.helper, order, replySlots: view.replySlots },
        ...(input.onSpawn ? { onSpawn: input.onSpawn } : {}),
        onSplit: helper ? undefined : read.onSplit,
        check: read.check
      })
      try {
        const rank = (turn: Record<string, unknown>) => order.get(String(turn.id)) ?? Infinity
        const supplied = returned
          .filter(
            (turn) =>
              turn.itemsView !== 'summary' &&
              turn.itemsView !== 'notLoaded' &&
              Array.isArray(turn.items) &&
              selectCodexHistoryTurn(turn, view)
          )
          .sort((a, b) => rank(a) - rank(b))
        let next = 0
        // A helper's settled turns, and those a copied thread inherited, are left as saved (only
        // those discovery picked are restored), but the helpers they spawned still go under them.
        const skipped =
          input.helper || view.turnThreads?.size
            ? (turn: Record<string, unknown>) => {
                if (selectCodexHistoryTurn(turn, view)) {
                  const from = view.turnThreads?.get(String(turn.id)) ?? input.threadId
                  announceCodexSpawns(turn, from, input.onSpawn)
                }
              }
            : undefined
        const pages = loadCodexHistory(read, missing.pages, confirmReceipts, skipped)
        for await (const turn of pages) {
          check()
          while (next < supplied.length && rank(supplied[next]!) <= rank(turn)) {
            await staging.restore(supplied[next++]!, turn)
            await yieldTurn()
          }
          if (selectCodexHistoryTurn(turn, view)) {
            await staging.restore(turn)
            staging.completeTurn()
          }
          await yieldTurn()
        }
        while (next < supplied.length) {
          await staging.restore(supplied[next++]!)
          await yieldTurn()
        }
        return await staging.finish(expectedCursor, input.assertCurrent)
      } catch (error) {
        if (limit) {
          return limit.recover(error)
        }
        return await staging.finishCompleted(error, expectedCursor, warn, input.assertCurrent)
      } finally {
        staging.dispose()
      }
    }
  })
  if (outcome === 'committed' || outcome === 'checked') {
    input.assertCurrent?.()
  }
  return outcome !== 'skipped' && !limit?.limited
}

type CodexCatchUpInput = Parameters<typeof catchUpCodexThread>[0]

/** One open's catch-ups (the chat's thread, then its helpers'), each its own history invocation. */
export function codexOpenCatchUps(
  owner: StructuredHistoryInvocationOwner,
  signal: AbortSignal,
  shared: Pick<
    CodexCatchUpInput,
    'connection' | 'sessionId' | 'subagentExecutions' | 'assertCurrent' | 'timeoutMs' | 'logger'
  >
) {
  return (
    sink: CodexCatchUpInput['sink'],
    threadId: string,
    options: Partial<CodexCatchUpInput>
  ): Promise<boolean> =>
    withStructuredHistoryInvocation(owner, signal, (invocation) =>
      catchUpCodexThread({ ...shared, threadId, sink, signal: invocation, ...options })
    )
}
