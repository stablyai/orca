import { hasAsyncQuestionDraft } from './native-chat-async-question-draft'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatAskDismissKey } from '../../../../../shared/native-chat/input/questions/native-chat-ask-dismiss-key'
import { useNativeChatPaneLifetimeEffect } from '../pane/ownership/native-chat-pane-lifetime'
import {
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore
} from 'react'
import {
  isNativeChatViewTabOpenAnywhere,
  NativeChatViewTabContext
} from '../pane/ownership/native-chat-view-memory'
import {
  aggregateAsyncQuestions,
  asyncQuestionOccurrenceId,
  type AsyncQuestionContributor,
  newestShownAsyncQuestionRow,
  scanPendingAsks
} from '../../../../../shared/native-chat/input/native-chat-ask'
import {
  takeNewAsyncQuestions,
  type SeenAsyncQuestions
} from '../../../../../shared/native-chat/input/questions/native-chat-new-async-questions'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'
import { nativeChatPromptDismissals as dismissals } from '@/store/native-chat/prompts/native-chat-prompt-dismissals'
import { shownStructuredAgentSessionAsyncQuestions } from '../../../../../shared/agent-session/view/structured-agent-session-async-questions'
import type { StructuredAgentSessionAsyncQuestionSkip } from './use-structured-agent-session-async-question-skip'
import { projectionBesideStreamedText } from '../../../../../shared/agent-session/view/structured-agent-session-streamed-text-rows'
import {
  heldSteerQueuedCards,
  isPendingNativeChatUserMessage,
  quotedByQueuedAnswer
} from '#shared/native-chat/input/questions/native-chat-ask-answer'
import { agentJournalSubmissionKey } from '#shared/agent-session/journal/agent-session-journal-item-key'
import { nativeChatAskScanOrder } from '#shared/native-chat/input/questions/native-chat-ask-order'

const NO_ANNOUNCEMENT = { id: 0, text: '' }
const NO_HELD_STEERS: ReturnType<typeof heldSteerQueuedCards> = []

// Skips a released view left behind, by tab, so closing the tab sweeps them; a rewind leaves old scopes, so few are kept.
const KEPT_ASYNC_SCOPES_PER_TAB = 8
const keptAsyncScopesByTab = new Map<string, Set<string>>()

function keepAsyncScopeForTab(tabId: string, scopeKey: string): void {
  if (dismissals.readAsync(scopeKey).size === 0) {
    return
  }
  const scopes = keptAsyncScopesByTab.get(tabId) ?? new Set<string>()
  scopes.delete(scopeKey)
  scopes.add(scopeKey)
  for (const stale of [...scopes].slice(0, Math.max(0, scopes.size - KEPT_ASYNC_SCOPES_PER_TAB))) {
    scopes.delete(stale)
    dismissals.forgetAsync(stale)
  }
  keptAsyncScopesByTab.set(tabId, scopes)
}

export function forgetNativeChatAsyncSkipsForTabs(tabIds: Iterable<string>): void {
  for (const tabId of tabIds) {
    keptAsyncScopesByTab.get(tabId)?.forEach((scopeKey) => dismissals.forgetAsync(scopeKey))
    keptAsyncScopesByTab.delete(tabId)
  }
}

// Until handover even a direct send is marked queued, but it has no queue card ID.
function isSavedDirectSend(message: NativeChatMessage): boolean {
  return (
    message.deliveryState === 'pending' &&
    message.journalRevision !== undefined &&
    !message.queuedMessageId &&
    isPendingNativeChatUserMessage(message)
  )
}

export type SubmittedAsyncAnswer = {
  clientMessageId: string
  omitted: ReadonlySet<string>
}

/** One async question's card: `promptKey` is its identity, `memoryKey` keeps its typed answer. */
export function asyncQuestionCardKeys({
  ownerKey,
  prompt
}: {
  ownerKey: string
  prompt: AskPrompt
}): { promptKey: string; memoryKey: string } {
  const promptKey = JSON.stringify([ownerKey, nativeChatAskDismissKey(prompt)])
  return { promptKey, memoryKey: `async-question:${promptKey}` }
}

function shownDesktopAsyncQuestions(
  contributors: readonly AsyncQuestionContributor[],
  messages: readonly NativeChatMessage[] | null,
  host: StructuredAgentSessionAsyncQuestionSkip,
  sourceScope: string,
  submittedAnswer?: SubmittedAsyncAnswer,
  holdsDraft?: (messageId: string, rows: readonly AsyncQuestionContributor[]) => boolean
): readonly AsyncQuestionContributor[] {
  let shown = shownStructuredAgentSessionAsyncQuestions(contributors, messages, host)
  if (!shown.length || !messages?.some(isSavedDirectSend)) {
    return shown
  }
  // A direct reply submits the whole card, even with questions left blank. Later asks can repeat.
  const upcoming = new Set(contributors.map((row) => row.sourceRowId))
  for (const message of nativeChatAskScanOrder(messages)) {
    upcoming.delete(message.id)
    if (!isSavedDirectSend(message)) {
      continue
    }
    const omitted =
      submittedAnswer && message.id === agentJournalSubmissionKey(submittedAnswer.clientMessageId)
        ? submittedAnswer.omitted
        : undefined
    const texts = [
      message.blocks.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('')
    ]
    if (
      omitted ||
      shown.some(
        (row) =>
          !upcoming.has(row.sourceRowId) &&
          row.questions.some((question) => quotedByQueuedAnswer(question, texts))
      )
    ) {
      // Another device's answer can quote this card while this tab has an unfinished reply.
      if (!omitted && holdsDraft?.(message.id, shown)) {
        continue
      }
      if (upcoming.size === 0 && !omitted?.size) {
        return []
      }
      shown = shown.filter(
        (row) =>
          upcoming.has(row.sourceRowId) || omitted?.has(asyncQuestionOccurrenceId(sourceScope, row))
      )
    }
  }
  return shown
}

export function useNativeChatAsyncQuestions({
  paneKey,
  sourceKey,
  sourceScope,
  viewKey,
  messages,
  settled,
  queuedTexts,
  submittedAnswer,
  skip
}: {
  paneKey: string
  sourceKey: string
  sourceScope: string
  viewKey: string | null
  messages: readonly NativeChatMessage[]
  settled: boolean
  /** Texts waiting in the chat's queue; one quoting a question holds it as answered. */
  queuedTexts?: readonly string[]
  submittedAnswer?: SubmittedAsyncAnswer
  /** The host's saved Skip, on a host that keeps one for every device. */
  skip?: StructuredAgentSessionAsyncQuestionSkip
}) {
  const viewTab = useContext(NativeChatViewTabContext)
  const scopeKey = viewTab
    ? JSON.stringify([viewTab.tabId, paneKey, sourceKey])
    : `${paneKey}:async:${sourceKey}`
  const owner = useMemo(() => ({ scopeKey, viewKey }), [scopeKey, viewKey])
  const active = useRef<object | null>(null)
  useLayoutEffect(() => {
    active.current = owner
    return () => {
      active.current = null
    }
  }, [owner])
  // A released view of an open tab keeps its skips, a tab moved to another workspace included; closing the tab sweeps them with the tab's other dismissals.
  useNativeChatPaneLifetimeEffect(
    useCallback(
      () => () => {
        if (viewTab && isNativeChatViewTabOpenAnywhere(viewTab)) {
          keepAsyncScopeForTab(viewTab.tabId, scopeKey)
        } else {
          dismissals.forgetAsync(scopeKey)
        }
      },
      [scopeKey, viewTab]
    )
  )
  const hidden = useSyncExternalStore(dismissals.subscribe, () => dismissals.readAsync(scopeKey))
  // Asks are tool calls and answers are sends, so a streamed reply's text revision keeps the scan.
  const structure = projectionBesideStreamedText(messages)
  const scan = useMemo(() => (settled ? scanPendingAsks(structure) : null), [structure, settled])
  const seen = useRef<SeenAsyncQuestions | null>(null)
  const [announcement, setAnnouncement] = useState(NO_ANNOUNCEMENT)
  // A steer the host still holds stands for its queue card: it holds the questions it quotes, one
  // shown from the host's waiting state included, and its answer stays queued until handed off.
  const heldSteers = useMemo(() => {
    const held = heldSteerQueuedCards(structure)
    return held.length > 0 ? held : NO_HELD_STEERS
  }, [structure])
  const skippedThrough = skip?.skippedThrough
  const awaiting = skip?.awaiting
  const ownerKey = JSON.stringify([scopeKey, viewKey])
  const aggregate = useCallback(
    (rows: readonly AsyncQuestionContributor[], texts?: readonly string[]) =>
      aggregateAsyncQuestions(
        rows,
        sourceScope,
        hidden,
        heldSteers.length ? [...(texts ?? []), ...heldSteers.map((card) => card.text)] : texts
      ),
    [sourceScope, hidden, heldSteers]
  )
  const contributors = useMemo(
    () =>
      shownDesktopAsyncQuestions(
        scan?.contributors ?? [],
        settled ? structure : null,
        { awaiting, skippedThrough },
        sourceScope,
        submittedAnswer,
        (messageId, rows) => {
          if (!viewTab || scan?.pendingAnswerId !== messageId) {
            return false
          }
          const prompt = aggregate(rows, queuedTexts)
          return (
            !!prompt &&
            hasAsyncQuestionDraft(viewTab, asyncQuestionCardKeys({ ownerKey, prompt }).memoryKey)
          )
        }
      ),
    [
      scan,
      awaiting,
      settled,
      structure,
      skippedThrough,
      sourceScope,
      submittedAnswer,
      aggregate,
      queuedTexts,
      viewTab,
      ownerKey
    ]
  )
  const promptForQueue = useCallback(
    (texts?: readonly string[]) => aggregate(contributors, texts),
    [aggregate, contributors]
  )
  const prompt = useMemo(() => promptForQueue(queuedTexts), [promptForQueue, queuedTexts])
  useEffect(() => {
    const text = scan ? takeNewAsyncQuestions(seen, sourceKey, scan.contributors, structure) : ''
    if (text || (scan && !prompt)) {
      setAnnouncement((current) => (text ? { id: current.id + 1, text } : NO_ANNOUNCEMENT))
    }
  }, [scan, structure, sourceKey, prompt])
  const save = skip?.save
  const dismiss = useCallback(
    (shown = prompt) => {
      if (active.current !== owner) {
        return
      }
      const ids = shown?.occurrenceIds ?? []
      dismissals.hideAsync(scopeKey, ids)
      const newest = newestShownAsyncQuestionRow(contributors, sourceScope, shown)
      // A Skip the host did not save shows its card again, as the status still waits on it.
      if (save && newest) {
        void save(newest).catch(() => dismissals.forgetAsync(scopeKey, ids))
      }
    },
    [owner, scopeKey, prompt, contributors, sourceScope, save]
  )
  return {
    prompt,
    promptForQueue,
    // Withdrawing a queued answer gives back a question that was absent at Submit.
    omittedOccurrences: (included: readonly string[] = []) => {
      const ids = new Set(contributors.map((row) => asyncQuestionOccurrenceId(sourceScope, row)))
      for (const id of included) {
        ids.delete(id)
      }
      return ids
    },
    announcement,
    answerPending: scan?.pendingAnswerId !== undefined,
    heldSteers,
    blocking: scan?.blocking ?? null,
    dismiss,
    ownerKey
  }
}
