import { appendCodexVoiceTranscript } from './codex-structured-journal-voice-transcripts'
import { CODEX_RELAY_CONTINUATION_RETIRED } from '../../app-server/codex-relay-item-continuation'
import { retireCodexRelayContinuation } from './codex-relay-continuation-retire'
import { createCodexProviderActivityReader } from '../../../native-chat/agent-session-wire/providers/provider-frame-activity'
import { recordCodexContextUsage } from './codex-context-usage'
import { CODEX_TOKEN_USAGE_METHOD } from '../background-work/codex-subagent-activity'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexJournalTranslationAdmission,
  type CodexJournalTranslator,
  type CodexHistoryTranslator,
  type CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import { settleCodexJournalSession } from './codex-structured-journal-settlement'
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
import type { CodexStructuredSessionEvent } from '../session-lifecycle/codex-structured-session-state'

export function createCodexJournalTranslator(
  deps: CodexJournalTranslatorDeps
): CodexJournalTranslator {
  const { restoreThread: _history, ...live } = createCodexTranslation(deps)
  return live
}

export function createCodexHistoryTranslator(
  deps: CodexJournalTranslatorDeps
): CodexHistoryTranslator {
  const { restoreThread, dispose } = createCodexTranslation(deps)
  return { restoreThread, dispose }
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
    compactions,
    goals,
    prompts
  } = createCodexJournalTranslatorWriters(deps)
  const flushStreams = (threadId?: string): CodexJournalTranslationAdmission =>
    items.streams.flush(threadId)
      ? CODEX_JOURNAL_ADMITTED
      : { accepted: false, reason: 'backpressure' }
  let readActivity = createCodexProviderActivityReader()
  const resetActivity = (threadId: string): void => {
    if (threadId === (deps.primaryThreadId?.() ?? null)) {
      readActivity = createCodexProviderActivityReader()
      deps.sink.setActivity?.(null)
    }
  }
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
    ...(deps.dispatchTurnOpener ? { turnOpener: deps.dispatchTurnOpener } : {}),
    ...(deps.now ? { now: deps.now } : {})
  })
  const routeThreadItem = createCodexThreadItemRouter({
    deps,
    items,
    turnBoundaries,
    genericFrames
  })
  const publishActivity = (
    event: Extract<CodexStructuredSessionEvent, { type: 'notification' }>,
    admission: CodexJournalTranslationAdmission
  ): CodexJournalTranslationAdmission => {
    if (!admission.accepted || event.threadId !== (deps.primaryThreadId?.() ?? null)) {
      return admission
    }
    const turnId = readCodexTurnId(event.params) ?? activeTurns.current(event.threadId)
    if (!turnId) {
      return admission
    }
    const text = readActivity(event.method, event.params)
    if (text !== undefined) {
      deps.sink.setActivity?.(text ? { turnId, text } : null)
    }
    return admission
  }

  return {
    seedTurnOrdinals: (threadId, turnId, ids) =>
      ids.forEach((id) => items.ordinals.ordinalFor(threadId, turnId, id)),
    seedRunningItems: (threadId, turnId, running, identities) =>
      running.map((item, i) => items.seedRunning(threadId, turnId, item, identities?.[i])),
    seedRunningOutput: (threadId, itemId, output) =>
      items.streams.seedText(threadId, itemId, output),
    seedKeptTurns: (threadId, turns) => turnBoundaries.seedKept(threadId, turns),
    restoreThread: (threadId, thread) => {
      if (threadId === (deps.primaryThreadId?.() ?? null)) {
        readActivity = createCodexProviderActivityReader()
      }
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
            turnBoundaries.ownsRecord(threadId, turnId)
              ? turnBoundaries.settled(threadId, turnId, {
                  state: 'interrupted',
                  completedAt: event.observedAt ?? deps.now?.() ?? Date.now()
                })
              : null,
          attributionFor,
          ...(deps.now ? { now: deps.now } : {})
        })
        if (!admission.accepted) {
          return admission
        }
        readActivity = createCodexProviderActivityReader()
        deps.sink.setActivity?.(null)
        items.activeItems.clear()
        prompts.pending.clear()
        turnBoundaries.clear()
        compactions.clear()
        goals.clear()
        return CODEX_JOURNAL_ADMITTED
      }
      if (event.type === 'notification') {
        const streamResult = items.streams.handle(event.threadId, event.method, event.params)
        if (streamResult.handled) {
          return publishActivity(event, streamResult.admission)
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
        return genericFrames.appendUnhandled(event.kind, event.payload, event.threadId)
      }
      if (event.type !== 'notification') {
        return CODEX_JOURNAL_ADMITTED
      }
      if (event.method === CODEX_RELAY_CONTINUATION_RETIRED) {
        return retireCodexRelayContinuation(items, deps.sink, event.threadId, event.params)
      }
      if (event.method === 'turn/started' || event.method === 'turn/completed') {
        if (event.method === 'turn/started') {
          return turnBoundaries.start(event)
        }
        const turnId = readCodexTurnId(event.params) ?? activeTurns.current(event.threadId)
        const failure = genericFrames.appendCompletionFailure(event.params, event.threadId, (id) =>
          commands.errorShown(event.threadId, { turnId: id })
        )
        if (!failure.accepted) {
          return failure
        }
        const admission = turnBoundaries.complete(event)
        if (admission.accepted && turnId) {
          genericFrames.forgetTurnFailure(event.threadId, turnId)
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
      // Child-thread usage must not replace the session's context reading.
      if (
        event.method === CODEX_TOKEN_USAGE_METHOD &&
        event.threadId === (deps.primaryThreadId?.() ?? null)
      ) {
        recordCodexContextUsage({
          sink: deps.sink,
          activeTurns,
          attributionFor,
          threadId: event.threadId,
          params: event.params,
          capturedAt: deps.now?.() ?? Date.now()
        })
      }
      if (event.method === 'item/started' || event.method === 'item/completed') {
        const routed = routeThreadItem(event)
        // Claimed items still need to publish turn activity.
        if (routed) {
          return publishActivity(event, routed)
        }
      }
      if (event.method === 'thread/realtime/item/completed') {
        const row = appendCodexVoiceTranscript(
          deps.sink,
          attributionFor,
          event.threadId,
          event.params
        )
        return publishActivity(event, row)
      }
      if (isCodexProviderRetryFrame(event)) {
        // Persist each retry as evidence and publish activity for the idle sweep.
        return publishActivity(
          event,
          genericFrames.appendFrameRow(event.threadId, event.params, {
            body: codexProviderRetryRowBody(event.params),
            classification: 'error-surface'
          })
        )
      }
      // An error adds a row; the subsequent turn/completed ends the turn.
      const unhandled = genericFrames.appendUnhandled(
        `notification:${event.method}`,
        event.params,
        event.threadId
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
    resolvePrompt: (journalItemId) => prompts.resolve(journalItemId),
    flush: () => {
      items.streams.flush()
      genericFrames.flush()
    },
    dispose: () => {
      items.dispose()
      prompts.dispose()
      genericFrames.dispose()
      turnBoundaries.clear()
      compactions.clear()
      goals.dispose()
    }
  }
}
