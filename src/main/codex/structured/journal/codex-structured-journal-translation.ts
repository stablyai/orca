import { McpServersLine } from '../../../native-chat/agent-session-wire/providers/mcp-servers-line'
import { CodexMcpStartupStatuses } from './codex-mcp-startup-statuses'
import { CODEX_RELAY_CONTINUATION_RETIRED } from '../../app-server/codex-relay-item-continuation'
import { retireCodexRelayContinuation } from './codex-relay-continuation-retire'
import { CODEX_TOKEN_USAGE_METHOD } from '../background-work/codex-subagent-activity'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexJournalTranslationAdmission,
  type CodexJournalTranslator,
  type CodexHistoryTranslator,
  type CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import {
  settleCodexGoneCommands,
  settleCodexJournalSession
} from './codex-structured-journal-settlement'
import {
  restoreCodexHistoryItem,
  restoreCodexJournalThread
} from './codex-structured-journal-translation-restore'
import { CodexJournalTurnBoundaries } from './codex-structured-journal-translation-turn-boundaries'
import { createCodexJournalTranslatorWriters } from './codex-structured-journal-translation-writers'
import { publishCodexTurnLifecycle } from './codex-structured-journal-translation-turns'
import { codexProviderRetryRowBody, isCodexProviderRetryFrame } from './codex-provider-retry-row'
import { createCodexThreadItemRouter } from './codex-structured-journal-thread-item-routing'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import {
  observeCodexExecutionFrame,
  readCodexBackgroundTaskFrame
} from '../background-work/codex-background-task-frames'

export function createCodexJournalTranslator(
  deps: CodexJournalTranslatorDeps
): CodexJournalTranslator {
  const { restoreThread: _history, ...live } = createCodexTranslation(deps)
  return live
}

function createCodexTranslation(
  deps: CodexJournalTranslatorDeps
): CodexJournalTranslator & CodexHistoryTranslator {
  const {
    activeTurns,
    commands,
    executions,
    attributionFor,
    genericFrames,
    items,
    contextUsage,
    resetActivity,
    publishActivity,
    resetActivityReader,
    clearActivity,
    compactions,
    goals,
    prompts
  } = createCodexJournalTranslatorWriters(deps)
  const flushStreams = (threadId?: string): CodexJournalTranslationAdmission =>
    items.streams.flush(threadId)
      ? CODEX_JOURNAL_ADMITTED
      : { accepted: false, reason: 'backpressure' }
  const turnBoundaries = new CodexJournalTurnBoundaries({
    sink: deps.sink,
    primaryThreadId: () => deps.primaryThreadId?.() ?? null,
    activeTurns,
    items,
    pendingPrompts: prompts.pending,
    ...(deps.clearPromptTurn ? { clearPromptTurn: deps.clearPromptTurn } : {}),
    flushSuppression: () => genericFrames.flush(),
    resetActivity,
    attributionFor,
    commands,
    contextUsage,
    ...(deps.dispatchTurnOpener ? { turnOpener: deps.dispatchTurnOpener } : {}),
    ...(deps.now ? { now: deps.now } : {})
  })
  const mcpLine = new McpServersLine(deps.sink, 'codex')
  const mcpStatuses = new CodexMcpStartupStatuses(mcpLine)
  const flushMcpLine = (threadId: string): void => {
    const turnId = activeTurns.current(threadId)
    mcpLine.flush(attributionFor(threadId, turnId).turnScope, Boolean(turnId))
  }
  const routeThreadItem = createCodexThreadItemRouter({
    deps,
    items,
    turnBoundaries,
    genericFrames
  })

  return {
    seedTurnOrdinals: (threadId, turnId, ids, restored) =>
      items.ordinals.seed(threadId, turnId, ids, restored),
    seedSavedRows: (rows) => rows?.forEach((identity, key) => items.identities.set(key, identity)),
    seedRunningItems: (threadId, turnId, running, identities) =>
      running.map((item, i) => items.seedRunning(threadId, turnId, item, identities?.[i])),
    seedRunningOutput: (threadId, itemId, output) =>
      items.streams.seedText(threadId, itemId, output),
    seedKeptTurns: (threadId, turns) => turnBoundaries.seedKept(threadId, turns),
    settleGoneCommands: (owner, threadId, itemIds) =>
      settleCodexGoneCommands({ owner, threadId, itemIds, sink: deps.sink, items, attributionFor }),
    restoreThread: (threadId, thread) => {
      resetActivityReader(threadId)
      return restoreCodexJournalThread({
        threadId,
        thread,
        currentTurnIds: activeTurns.byThread,
        ordinals: items.ordinals,
        handleItem: (event) =>
          restoreCodexHistoryItem(event, {
            primaryThreadId: deps.primaryThreadId?.() ?? null,
            compactions,
            items,
            executions
          }),
        ...(deps.sessionId !== undefined
          ? {
              restoreTurnLifecycle: (turnLifecycle) =>
                publishCodexTurnLifecycle({
                  sink: deps.sink,
                  primaryThreadId: deps.primaryThreadId?.() ?? null,
                  sessionId: deps.sessionId as string,
                  threadId,
                  ...turnLifecycle
                })
            }
          : {}),
        flush: items.streams.flush
      })
    },
    handle: (event) => {
      const primaryThreadId = deps.primaryThreadId?.() ?? null
      genericFrames.receive(event.type === 'notification' ? event.observedAt : undefined)
      if (event.type === 'notification' && primaryThreadId !== null) {
        // Register execution first so rows from this frame carry the child's run.
        observeCodexExecutionFrame(
          executions,
          readCodexBackgroundTaskFrame(event, primaryThreadId),
          primaryThreadId
        )
      }
      if (event.type === 'ended') {
        const streamAdmission = flushStreams()
        if (!streamAdmission.accepted) {
          return streamAdmission
        }
        const suppressionAdmission = genericFrames.flush()
        if (!suppressionAdmission.accepted) {
          return suppressionAdmission
        }
        const settledTurnIds = new Set<string>()
        const admission = settleCodexJournalSession({
          event,
          sink: deps.sink,
          streams: items.streams,
          activeItems: items.activeItems,
          pendingPrompts: prompts.pending,
          currentTurnIds: activeTurns.byThread,
          primaryThreadId: deps.primaryThreadId?.() ?? null,
          ordinals: items.ordinals,
          // Exit supplies no provider verdict; the journal's Stop event determines cancellation.
          settledTurnLifecycle: (threadId, turnId) =>
            contextUsage.settledLifecycle(event.sessionId, turnId, settledTurnIds, () =>
              turnBoundaries.ownsRecord(threadId, turnId)
                ? turnBoundaries.settled(threadId, turnId, {
                    state: 'interrupted',
                    completedAt: event.observedAt ?? deps.now?.() ?? Date.now()
                  })
                : null
            ),
          attributionFor,
          ...(deps.now ? { now: deps.now } : {})
        })
        if (!admission.accepted) {
          return admission
        }
        contextUsage.sessionSettled(event.sessionId, settledTurnIds)
        clearActivity()
        items.activeItems.clear()
        items.openText.clear()
        prompts.pending.clear()
        turnBoundaries.clear()
        compactions.clear()
        goals.clear()
        return CODEX_JOURNAL_ADMITTED
      }
      if (event.type === 'notification') {
        const streamResult = items.openText.handleStream(event)
        if (streamResult.handled) {
          return publishActivity(event, streamResult.admission)
        }
        if (event.method === CODEX_TOKEN_USAGE_METHOD) {
          const capturedAt = event.observedAt ?? deps.now?.() ?? Date.now()
          const { threadId, params } = event
          compactions.observeUsage(threadId, params)
          contextUsage.recordPrimary(primaryThreadId, {
            activeTurns,
            attributionFor,
            threadId,
            params,
            capturedAt
          })
          return publishActivity(event, CODEX_JOURNAL_ADMITTED)
        }
        const discarded = items.openText.discardBeforeFlush(event)
        if (!discarded.accepted) {
          return discarded
        }
      }
      const streamAdmission = flushStreams('threadId' in event ? event.threadId : undefined)
      if (!streamAdmission.accepted) {
        return streamAdmission
      }
      if (event.type === 'prompt') {
        const suppressionAdmission = genericFrames.flush()
        return suppressionAdmission.accepted ? prompts.handle(event) : suppressionAdmission
      }
      if (event.type === 'server-request') {
        const requestKey = `request:${event.method}`
        return genericFrames.appendUnhandled(requestKey, event.params, event.threadId)
      }
      if (event.type === 'provider-frame') {
        return genericFrames.appendUnhandled(
          event.kind,
          event.payload,
          event.threadId,
          turnBoundaries
        )
      }
      if (event.type !== 'notification') {
        return CODEX_JOURNAL_ADMITTED
      }
      if (event.threadId === primaryThreadId && mcpStatuses.observe(event.method, event.params)) {
        flushMcpLine(event.threadId)
      }
      if (event.method === CODEX_RELAY_CONTINUATION_RETIRED) {
        return retireCodexRelayContinuation(items, deps.sink, event.threadId, event.params)
      }
      if (event.method === 'turn/started' || event.method === 'turn/completed') {
        if (event.method === 'turn/started') {
          const started = turnBoundaries.start(event)
          if (started.accepted && event.threadId === primaryThreadId) {
            flushMcpLine(event.threadId)
          }
          return started
        }
        const turnId = readCodexTurnId(event.params) ?? activeTurns.current(event.threadId)
        const failure = genericFrames.appendCompletionFailure(event.params, event.threadId, (id) =>
          commands.errorShown(event.threadId, { turnId: id })
        )
        if (!failure.accepted) {
          return failure
        }
        compactions.turnEnded(event.threadId, event.params)
        const admission = turnBoundaries.complete(event)
        if (admission.accepted && turnId) {
          genericFrames.forgetTurnFailure(event.threadId, turnId)
          items.openText.forgetTurn(event.threadId, turnId)
        }
        return admission
      }
      const compaction = compactions.handle(event)
      if (compaction) {
        return publishActivity(event, compaction)
      }
      const goal = goals.handle(event)
      if (goal) {
        return publishActivity(event, goal)
      }
      if (event.method === 'item/started' || event.method === 'item/completed') {
        const routed = routeThreadItem(event)
        // Claimed items still need to publish turn activity.
        if (routed) {
          return publishActivity(event, routed)
        }
      }
      if (isCodexProviderRetryFrame(event)) {
        const liveRetryShown =
          event.threadId === primaryThreadId &&
          Boolean(readCodexTurnId(event.params) ?? activeTurns.current(event.threadId))
        // Persist each retry as evidence and publish activity for the idle sweep.
        return publishActivity(
          event,
          genericFrames.appendFrameRow(event.threadId, event.params, {
            body: codexProviderRetryRowBody(
              event.params,
              liveRetryShown ? { liveRetryShown: true } : undefined
            ),
            classification: 'error-surface'
          })
        )
      }
      // An error adds a row; the subsequent turn/completed ends the turn.
      const unhandled = genericFrames.appendUnhandled(
        `notification:${event.method}`,
        event.params,
        event.threadId,
        turnBoundaries
      )
      if (unhandled.accepted && event.method === 'error') {
        commands.errorShown(event.threadId, event.params, activeTurns.current(event.threadId))
      }
      return publishActivity(event, unhandled)
    },
    beginCommand: (command) => commands.begin(command),
    forgetCommand: (turnId) => commands.forget(turnId),
    commandProviderTurnId: (turnId) => commands.providerTurnId(turnId),
    cancelPrompt: (journalItemId) => prompts.cancel(journalItemId),
    tombstonePrompts: (settlementId, identities) => prompts.tombstone(settlementId, identities),
    resolvePrompt: (journalItemId) => prompts.resolve(journalItemId),
    flush: () => {
      items.streams.flush()
      genericFrames.flush()
    },
    dispose: () => {
      contextUsage.dispose()
      items.dispose()
      prompts.dispose()
      genericFrames.dispose()
      turnBoundaries.clear()
      compactions.clear()
      goals.dispose()
    }
  }
}
