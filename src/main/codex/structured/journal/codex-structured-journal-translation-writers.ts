import { CodexJournalCompactions } from './codex-structured-journal-compactions'
import { CodexContextUsageTracker } from './codex-context-usage'
import { createCodexProviderActivityReader } from '../../../native-chat/agent-session-wire/providers/provider-frame-activity'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type { CodexStructuredSessionEvent } from '../session-lifecycle/codex-structured-session-state'
import type {
  CodexJournalTranslationAdmission,
  CodexJournalTranslatorDeps
} from './codex-structured-journal-contracts'
import { CodexJournalGenericFrames } from './codex-structured-journal-generic-frames'
import { CodexJournalGoals } from './codex-structured-journal-goals'
import { CodexJournalItems } from './codex-structured-journal-items'
import { CodexJournalPrompts } from './codex-structured-journal-prompts'
import { CodexJournalActiveTurns } from './codex-structured-journal-translation-turn-state'
import { CodexJournalTurnScopes } from './codex-journal-turn-scopes'
import { CodexJournalCommandTurn } from './codex-journal-command-turn'
import { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import {
  CodexSubagentLinkage,
  type CodexRowAttribution
} from '../background-work/codex-subagent-linkage'

export function createCodexJournalTranslatorWriters(deps: CodexJournalTranslatorDeps) {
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
      model: (threadId) => (threadId === primaryThreadId() ? deps.model?.() : undefined),
      compactionFailed: (threadId) => compactions.unfinished(threadId),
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
  const compactions = new CodexJournalCompactions(
    deps.sink,
    activeTurn,
    attributionFor,
    (threadId, turnId) => {
      commands.compacted(threadId, turnId)
      if (threadId === primaryThreadId()) {
        contextUsage.compacted()
      }
    }
  )
  let readActivity = createCodexProviderActivityReader()
  const resetActivity = (threadId: string): void => {
    if (threadId === primaryThreadId()) {
      readActivity = createCodexProviderActivityReader()
      deps.sink.setActivity?.(null)
    }
  }
  const publishActivity = (
    event: Extract<CodexStructuredSessionEvent, { type: 'notification' }>,
    admission: CodexJournalTranslationAdmission,
    repeatedStart = false
  ): CodexJournalTranslationAdmission => {
    if (!admission.accepted || event.threadId !== primaryThreadId()) {
      return admission
    }
    const running = activeTurns.current(event.threadId)
    const turnId = readCodexTurnId(event.params) ?? running
    // A command left running reports under its finished turn, which must not replace this one's line.
    if (!turnId || (running && turnId !== running)) {
      return admission
    }
    const activity = readActivity(event.method, event.params, event.observedAt, repeatedStart)
    if (activity !== undefined) {
      // A command's activity belongs to its journal turn, such as a /compact's.
      const journalTurnId = commands.journalTurnId(event.threadId, turnId)
      deps.sink.setActivity?.(
        activity
          ? {
              turnId: journalTurnId,
              text: activity.text,
              ...(activity.retry ? { retry: activity.retry } : {})
            }
          : null
      )
    }
    return admission
  }
  return {
    activeTurns,
    commands,
    executions,
    attributionFor,
    genericFrames,
    items,
    contextUsage,
    resetActivity,
    publishActivity,
    resetActivityReader: (threadId: string) => {
      if (threadId === primaryThreadId()) {
        readActivity = createCodexProviderActivityReader()
      }
    },
    clearActivity: () => {
      readActivity = createCodexProviderActivityReader()
      deps.sink.setActivity?.(null)
    },
    compactions,
    goals: new CodexJournalGoals(deps.sink, attributionFor),
    prompts: new CodexJournalPrompts(
      producerDeps,
      (threadId, itemId) => items.detailFor(threadId, itemId),
      activeTurn
    )
  }
}
