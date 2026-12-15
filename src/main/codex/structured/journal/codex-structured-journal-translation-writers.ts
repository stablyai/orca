import { CodexJournalCompactions } from './codex-structured-journal-compactions'
import { CodexContextUsageTracker } from './codex-context-usage'
import { createCodexProviderActivityReader } from '../../../native-chat/agent-session-wire/providers/provider-frame-activity'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import { readCodexThreadItem } from '../items/codex-thread-item-identity'
import { codexStructuredItemKey } from '../items/codex-structured-item-stream-bounds'
import { readCodexNotificationThreadItem } from '../background-work/codex-subagent-activity'
import type {
  CodexJournalItemNotification,
  CodexKeptTurnState,
  CodexJournalTranslationAdmission,
  CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import { CodexJournalGenericFrames } from './codex-structured-journal-generic-frames'
import { CodexJournalGoals } from './codex-structured-journal-goals'
import { CodexJournalItems } from './codex-structured-journal-items'
import { CodexJournalPrompts } from './codex-structured-journal-prompts'
import { CodexJournalKeptTurns } from './codex-journal-kept-turns'
import {
  CodexJournalActiveTurns,
  CodexJournalRecentTurns
} from './codex-structured-journal-translation-turn-state'
import { CodexJournalTurnScopes } from './codex-journal-turn-scopes'
import { CodexJournalCommandTurn } from './codex-journal-command-turn'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import {
  CodexSubagentLinkage,
  type CodexRowAttribution
} from '../background-work/codex-subagent-linkage'

export function createCodexJournalTranslatorWriters(deps: CodexJournalTranslatorDeps) {
  const kept = new CodexJournalKeptTurns()
  const recentTurns = new CodexJournalRecentTurns()
  const activeTurns = new CodexJournalActiveTurns()
  const activeTurn = (threadId: string): string | null => activeTurns.current(threadId)
  const primaryThreadId = (): string | null => deps.primaryThreadId?.() ?? null
  const commands = new CodexJournalCommandTurn()
  const turnScopes = new CodexJournalTurnScopes({
    sessionId: deps.sessionId,
    primaryThreadId,
    activeTurn,
    commandScope: (turnId) => commands.scopeFor(turnId)
  })
  // Translator and background tracker can feed the same frame; execution updates are idempotent.
  const executions = deps.subagentExecutions ?? new CodexSubagentExecutions()
  const { linkageFor } = new CodexSubagentLinkage({ primaryThreadId, executions })
  const attributionFor: CodexRowAttribution = (threadId, turnId) => ({
    ...linkageFor(threadId, turnId),
    turnScope: turnScopes.scopeFor(threadId, turnId)
  })
  const producerDeps = { ...deps, attributionFor }
  const genericFrames = new CodexJournalGenericFrames(
    {
      ...producerDeps,
      stopTurnId: (threadId, providerTurnId) => commands.journalTurnId(threadId, providerTurnId)
    },
    activeTurn
  )
  const items = new CodexJournalItems(
    producerDeps,
    activeTurn,
    (threadId, turnId) => genericFrames.suppress(threadId, turnId),
    (threadId) => executions.label(threadId)
  )
  const contextUsage = new CodexContextUsageTracker(deps.sink)
  let readActivity = createCodexProviderActivityReader()
  let owner: string | null = null
  let awaitingConfirmation: string | null = null
  const clearActivity = (): void => {
    owner = null
    readActivity = createCodexProviderActivityReader()
    deps.sink.setActivity?.(null)
  }
  const resetActivity = (threadId: string): void => {
    if (threadId === primaryThreadId()) {
      clearActivity()
    }
  }
  const finished = (threadId: string, turnId: string) =>
    kept.isFinished(threadId, turnId) || recentTurns.wasSettled(turnId)
  const activityTurn = (
    { threadId, params, method }: CodexJournalItemNotification,
    retry = false
  ): string | null => {
    if (threadId !== primaryThreadId() || readActivity.failed()) {
      return null
    }
    const id = readCodexTurnId(params) ?? activeTurn(threadId)
    if (!id || (owner && id !== owner)) {
      return null
    }
    if (owner) {
      return method === 'error' || activeTurns.has(threadId, id) ? id : null
    }
    // An explicit retry can precede turn/started, but never reopen a settled turn.
    return retry &&
      !finished(threadId, id) &&
      !activeTurns.has(threadId, id) &&
      commands.journalTurnId(threadId, id) === id
      ? id
      : null
  }
  const activity = {
    start(threadId: string, turnId: string, dispatched: boolean) {
      if (threadId !== primaryThreadId()) {
        return
      }
      // Only the latest ambiguous start can be confirmed after admission.
      if (
        activeTurns.has(threadId, turnId) &&
        (!dispatched || awaitingConfirmation !== turnId || activeTurn(threadId) !== turnId)
      ) {
        return
      }
      awaitingConfirmation = null
      if (owner === turnId) {
        const retry = readActivity.retry()
        const journalId = commands.journalTurnId(threadId, turnId)
        if (retry && journalId !== turnId) {
          deps.sink.setActivity?.({ turnId: journalId, ...retry })
        }
        return
      }
      if (
        dispatched ||
        commands.settlementReuse(threadId, turnId) !== undefined ||
        !finished(threadId, turnId)
      ) {
        clearActivity()
        owner = turnId
      } else {
        awaitingConfirmation = turnId
      }
    },
    end(threadId: string, turnId: string) {
      if (threadId === primaryThreadId()) {
        recentTurns.recordSettlement(turnId)
        if (awaitingConfirmation === turnId) {
          awaitingConfirmation = null
        }
        if (turnId === owner) {
          clearActivity()
        }
      }
    },
    seed(threadId: string, turns: readonly CodexKeptTurnState[]) {
      const running = turns.findLast((turn) => turn.running)
      if (running) {
        activity.start(threadId, running.id, true)
      }
      kept.seed(threadId, turns, activeTurns)
    },
    replayedStart(event: CodexJournalItemNotification) {
      if (event.method !== 'item/started' || !owner) {
        return false
      }
      const item = readCodexNotificationThreadItem(event.params, readCodexThreadItem)
      return (
        item !== null &&
        items.activeItems.get(codexStructuredItemKey(event.threadId, item.id))?.turnId === owner
      )
    },
    retryTurn: (event: CodexJournalItemNotification) => activityTurn(event, true),
    dispose() {
      if (owner) {
        clearActivity()
      }
    }
  }
  const publishActivity = (
    event: CodexJournalItemNotification,
    admission: CodexJournalTranslationAdmission,
    turnId = activityTurn(event)
  ): CodexJournalTranslationAdmission => {
    if (!admission.accepted || !turnId) {
      return admission
    }
    if (owner !== turnId) {
      awaitingConfirmation = null
      owner = turnId
    }
    const update = readActivity(event.method, event.params, event.observedAt)
    if (update !== undefined) {
      // A command's activity belongs to its journal turn, such as a /compact's.
      const journalTurnId = commands.journalTurnId(event.threadId, turnId)
      deps.sink.setActivity?.(update ? { turnId: journalTurnId, ...update } : null)
    }
    return admission
  }
  return {
    kept,
    recentTurns,
    activeTurns,
    commands,
    executions,
    attributionFor,
    genericFrames,
    items,
    contextUsage,
    resetActivity,
    publishActivity,
    activity,
    clearActivity,
    compactions: new CodexJournalCompactions(
      deps.sink,
      activeTurn,
      attributionFor,
      (threadId, turnId) => {
        commands.compacted(threadId, turnId)
        if (threadId === primaryThreadId()) {
          contextUsage.compacted()
        }
      }
    ),
    goals: new CodexJournalGoals(deps.sink, attributionFor),
    prompts: new CodexJournalPrompts(
      producerDeps,
      (threadId, itemId) => items.detailFor(threadId, itemId),
      activeTurn
    )
  }
}
