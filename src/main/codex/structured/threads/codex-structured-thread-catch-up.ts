import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import { readCodexJournalRecord } from '../journal/codex-structured-journal-translation-values'
import {
  codexItemIdentity,
  readCodexThreadItem,
  type CodexThreadItem
} from '../items/codex-thread-item-identity'
import { CodexTurnOrdinals } from '../journal/codex-turn-ordinals'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import {
  continuedOutsideNotice,
  runHistoryCatchUp
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'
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
import { readCodexHistoryJournalView } from '../../history/journal-views/codex-history-journal-view'
import {
  withStructuredHistoryInvocation,
  type StructuredHistoryInvocationOwner
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-invocation'
import type { CodexHistoryHelper } from '../../history/journal-views/codex-history-helper-import'
import { readCodexSubagentAnnouncements } from '../background-work/codex-subagent-activity'

/** Catch-up failures do not fail open; abandoned invocations cannot write. False: it was skipped. */
export async function catchUpCodexThread(input: {
  connection: Pick<CodexAppServerConnection, 'request'>
  threadId: string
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
  onHelperCards?: (cards: {
    working: ReadonlyMap<string, string | null>
    hadHelpers: boolean
    settled: ReadonlySet<string>
  }) => void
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
  /** Codex's history matched what the chat had: every turn known and settled, nothing rewound. */
  onHistoryUnchanged?: () => void
}): Promise<boolean> {
  let unchanged = false
  let restoreHelpers: (() => void) | undefined
  let discardHelpers: (() => void) | undefined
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
      readCodexHistoryJournalView(
        history,
        input.threadId,
        signal,
        input.helper !== undefined,
        input.onHelperCards !== undefined
      ),
    prepare: async ({ view: readView, history, signal, deadline, check, yieldTurn }) => {
      const view = await readView()
      if (view.workingHelpers) {
        input.onHelperCards?.({
          working: view.workingHelpers,
          hadHelpers: view.hadHelpers === true,
          settled: view.settledHelpers ?? new Set()
        })
      }
      const read = {
        connection: input.connection,
        threadId: input.threadId,
        signal,
        deadline,
        check
      }
      const unresolved = new Set(view.unresolvedIds)
      const settle = async (
        clientMessageId: string,
        providerIdentity: AgentJournalItemIdentity
      ) => {
        check()
        if (
          input.sink.journalHistory?.() !== history ||
          (await history.reads.physicalCursor()).epoch !== view.epoch
        ) {
          throw new Error('stale-history')
        }
        check()
        await waitForPromiseWithSignal(
          Promise.resolve(input.onReceipt?.(clientMessageId, providerIdentity)),
          signal
        )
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
      for await (const turn of paginate && unresolved.size ? loadCodexReceiptHistory(read) : []) {
        await confirmReceipts(turn)
        await yieldTurn()
        if (!unresolved.size) {
          break
        }
      }
      // Receipts settled since the first read change it; a helper's view has none to settle.
      if (!input.helper) {
        Object.assign(view, await readCodexHistoryJournalView(history, input.threadId, signal))
      }
      // A helper spawned with its parent's context lists the parent's turns too: they aren't its own.
      if (input.helper?.inherited?.size) {
        view.covered = new Set([...(view.covered ?? []), ...input.helper.inherited])
      }
      const expectedCursor = view.physicalCursor
      const missing = paginate
        ? await discoverCodexHistory(read, view, input.helper !== undefined)
        : {
            pages: [],
            order: [...seen],
            starts: codexTurnStarts(returned),
            rewound: view.latest !== null && !seen.has(view.latest)
          }
      const turnIds = input.helper ? [...new Set([...view.known, ...missing.order])] : missing.order
      input.onTurnIds?.(turnIds, missing.starts)
      unchanged =
        !missing.rewound &&
        !view.unresolvedOrigin &&
        missing.order.every((id) => view.known.has(id) && view.terminal?.has(id))
      const staging = createCodexHistoryImportPlan({
        sessionId: input.sessionId,
        threadId: input.threadId,
        epoch: history.cursor().epoch,
        reads: history.reads,
        nativePromptKeys: view.nativePromptKeys,
        subagentExecutions: input.subagentExecutions,
        outsideNotice:
          view.hasRows && !input.helper ? continuedOutsideNotice(missing.rewound) : undefined,
        liveTurns: input.liveTurns === true,
        ...(input.helper ? { helper: input.helper } : {}),
        ...(input.onSpawn ? { onSpawn: input.onSpawn } : {}),
        check
      })
      discardHelpers = staging.discardHelpers
      try {
        const order = new Map(missing.order.map((id, index) => [id, index]))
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
        let groupId: unknown
        const offer = async (turn: Record<string, unknown>) => {
          if (!selectCodexHistoryTurn(turn, view)) {
            return
          }
          if (groupId !== turn.id) {
            staging.completeTurn()
          }
          groupId = turn.id
          await staging.restore(turn)
        }
        // A helper's settled turns are left as saved (only those discovery picked are restored),
        // but the helpers they spawned still go under it.
        const skipped = input.helper
          ? (turn: Record<string, unknown>) => {
              if (selectCodexHistoryTurn(turn, view)) {
                announceSpawns(turn, input.threadId, input.onSpawn)
              }
            }
          : undefined
        const pages = loadCodexHistory(read, missing.pages, confirmReceipts, skipped)
        for await (const turn of pages) {
          check()
          while (next < supplied.length && rank(supplied[next]!) <= rank(turn)) {
            await offer(supplied[next++]!)
            await yieldTurn()
          }
          if (selectCodexHistoryTurn(turn, view)) {
            await offer(turn)
          }
          await yieldTurn()
        }
        while (next < supplied.length) {
          await offer(supplied[next++]!)
          await yieldTurn()
        }
        const plan = staging.finish()
        restoreHelpers = staging.restoreHelpers
        return plan ? { ...plan, expectedCursor } : null
      } finally {
        staging.dispose()
      }
    }
  })
  try {
    if (outcome === 'committed' || outcome === 'checked') {
      input.assertCurrent?.()
      restoreHelpers?.()
    }
  } finally {
    discardHelpers?.()
  }
  if (unchanged && outcome !== 'skipped') {
    input.onHistoryUnchanged?.()
  }
  return outcome !== 'skipped'
}

/** The helpers a turn spawned, without restoring it. */
function announceSpawns(
  turn: Record<string, unknown>,
  threadId: string,
  onSpawn: CodexCatchUpInput['onSpawn']
): void {
  for (const raw of onSpawn && Array.isArray(turn.items) ? turn.items : []) {
    const item = readCodexThreadItem(raw)
    for (const announcement of item ? readCodexSubagentAnnouncements(item, threadId) : []) {
      if (announcement.spawned) {
        onSpawn!(announcement.agentThreadId, String(turn.id), item!)
      }
    }
  }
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
