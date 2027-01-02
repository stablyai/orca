import { useEffect, useMemo } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { latestAgentSessionContextClearSequence } from '#shared/agent-session/conversation-context/agent-session-context-clear'
import type { AgentSessionLatestTurn } from '#shared/agent-session/agent-session-wire'
import type {
  AgentJournalRenderItem,
  AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSubagentRoster } from '#shared/agent-session/view/structured-agent-session-subagent-roster'
import type {
  NativeChatMessage,
  NativeChatSubagentEntry
} from '#shared/native-chat/native-chat-types'
import { normalizeSubagentState } from '#shared/native-chat/transcript/subagents/native-chat-subagent-summary'
import type { NativeChatSubagentRow } from '#shared/native-chat/transcript/native-chat-transcript-projection'
import {
  useNativeChatTurnMembership,
  type NativeChatTurnRows
} from '../conversation/slots/use-native-chat-turn-membership'
import type { NativeChatSubagentView } from '@/lib/agent-session/navigation/native-chat-open-subagent'
import { nativeChatSubagentHistoryStep } from './native-chat-subagent-history'
import {
  nativeChatSubagentChain,
  nativeChatSubagentEntries,
  nativeChatSubagentHeads,
  nativeChatSubagentRowsInOrder
} from './native-chat-subagent-scope'
import {
  nativeChatSubagentEnding,
  nativeChatSubagentEndingFromKey,
  nativeChatSubagentEndingKey,
  nativeChatSubagentEndingMessage,
  type NativeChatSubagentAside
} from './native-chat-subagent-ending'
import {
  NativeChatSubagentNeedsYouLine,
  NativeChatSubagentReadOnlyBar,
  NativeChatSubagentSheetHeader,
  NativeChatSubagentUnreadLine
} from './NativeChatSubagentSheetHeader'
import { NativeChatSubagentViewBar } from './NativeChatSubagentViewBar'
import { NativeChatSubagentPrompt } from './NativeChatSubagentPrompt'
import { nativeChatSubagentHandoff } from './native-chat-subagent-handoff'
import {
  projectionBesideStreamedText,
  noteStreamedTextRevisedList,
  rowsBesideStreamedText,
  stageBesideStreamedText
} from '#shared/agent-session/view/structured-agent-session-streamed-text-rows'

const NO_MESSAGES: readonly NativeChatMessage[] = []
const NO_SUBAGENT_ROWS: readonly NativeChatSubagentRow[] = []
const NO_TURN_KEYS: readonly (string | undefined)[] = []
const NO_ENTRIES: ReadonlyMap<string, NativeChatSubagentEntry> = new Map()
const NO_CHAIN: readonly string[] = []

function asideText(aside: NativeChatSubagentAside, t: Translate): string {
  switch (aside) {
    case 'no-steps':
      return t('components.native-chat.subagents.noSteps', 'No steps yet')
    case 'cleared':
      return t(
        'components.native-chat.subagents.beforeClear',
        'This subagent ran before the chat was cleared'
      )
    case 'stopped':
      return t('components.native-chat.subagents.stoppedBeforeReply', 'Stopped before replying')
    case 'no-reply':
      return t('components.native-chat.subagents.noReply', 'Ended without a reply')
  }
}

/** What a transcript draws: the conversation in its turns, or one subagent's own rows with none. */
function subagentOwnRows(rows: readonly NativeChatSubagentRow[] | undefined): NativeChatMessage[] {
  return (rows ?? NO_SUBAGENT_ROWS).map(({ message }) => message)
}

type SubagentViewInput = {
  view: NativeChatSubagentView | undefined
  conversation: readonly NativeChatMessage[]
  subagentRows: ReadonlyMap<string, readonly NativeChatSubagentRow[]>
  roster: StructuredAgentSubagentRoster | undefined
  journalItems: readonly AgentJournalRenderItem[] | undefined
  isWorking: boolean
}

/** A chat groups the visible rows into turns. A bot in a room already has its turn. */
export function useNativeChatSubagentScope(
  input: SubagentViewInput & {
    journalSubmissions: readonly AgentJournalSubmission[] | undefined
    latestTurn: AgentSessionLatestTurn | null | undefined
    hasOlder: boolean
  }
) {
  const scope = useNativeChatSubagentView(input)
  const { agentId, messages, savedMessages, subagentStructure } = scope
  const parent = agentId === null ? input : null
  // Child edits and PRs count in the conversation's turns, which a subagent's view does not draw.
  const rowsInOrder = useMemo(
    () => (agentId === null ? nativeChatSubagentRowsInOrder(subagentStructure) : NO_SUBAGENT_ROWS),
    [agentId, subagentStructure]
  )
  const conversationTurns = useNativeChatTurnMembership(
    parent ? messages : NO_MESSAGES,
    parent?.journalItems,
    parent?.journalSubmissions,
    parent?.latestTurn,
    parent?.hasOlder
  )
  const ownTurns = useMemo<NativeChatTurnRows | null>(
    () =>
      agentId === null
        ? null
        : {
            messages,
            turnKeys: NO_TURN_KEYS,
            liveTurnKey: undefined,
            structureMessages: savedMessages
          },
    [agentId, messages, savedMessages]
  )
  return {
    ...scope,
    rowsInOrder,
    turnRows: ownTurns ?? conversationTurns,
    /** The conversation's turns; null in a subagent's view. */
    conversationTurns: parent ? conversationTurns : null
  }
}

export function useNativeChatSubagentView({
  view,
  conversation,
  subagentRows,
  roster,
  journalItems,
  isWorking
}: SubagentViewInput) {
  const agentId = view?.agentId ?? null
  // Entries, heads and child rows in order read no reply text, so they hold while a reply or a
  // child streams; drawn rows still come from the current lists.
  const savedConversation = projectionBesideStreamedText(conversation)
  const subagentStructure = stageBesideStreamedText(subagentRows)
  const savedJournal = journalItems && rowsBesideStreamedText(journalItems)
  // The conversation names its subagents only for heads, which need rows; a subagent's header lists them all.
  const entries = useMemo(
    () =>
      agentId === null && subagentStructure.size === 0
        ? NO_ENTRIES
        : nativeChatSubagentEntries(savedConversation, subagentStructure, roster),
    [agentId, savedConversation, roster, subagentStructure]
  )
  const t = useTranslate()
  const entry = agentId === null ? undefined : entries.get(agentId)
  const chain = useMemo(
    () => (agentId === null ? NO_CHAIN : nativeChatSubagentChain(agentId, subagentStructure)),
    [agentId, subagentStructure]
  )
  const parentId = chain.at(-2) ?? null
  const noteParent = view?.noteParent
  useEffect(() => {
    noteParent?.(parentId)
  }, [noteParent, parentId])
  const handoff = useMemo(
    () =>
      agentId === null
        ? null
        : nativeChatSubagentHandoff({
            agentId,
            journalItems: savedJournal,
            conversation: savedConversation,
            subagentRows: subagentStructure
          }),
    [agentId, savedConversation, savedJournal, subagentStructure]
  )
  // A subagent's view pages history only while older history still holds its spawn.
  const history = useMemo(
    () =>
      agentId === null
        ? 'page'
        : nativeChatSubagentHistoryStep({
            agentId,
            conversation: savedConversation,
            subagentRows: subagentStructure,
            roster,
            historyFloor: () => latestAgentSessionContextClearSequence(savedJournal ?? [])
          }),
    [agentId, savedConversation, savedJournal, roster, subagentStructure]
  )
  // A subagent's own rows, and the same rows as last saved. Its ending compares the reply with the
  // current text; both lists share the one ending row, which holds while the result is the same.
  // Keyed on the shown subagent's own list, which holds while only other subagents stream.
  const savedOwnRows = agentId === null ? undefined : subagentStructure.get(agentId)
  const ownRows = agentId === null ? undefined : subagentRows.get(agentId)
  const savedOwn = useMemo(
    () => (agentId === null ? NO_MESSAGES : subagentOwnRows(savedOwnRows)),
    [agentId, savedOwnRows]
  )
  // Its own reply streaming revises only text, so every stage that reads none holds on the saved rows.
  const own = useMemo(
    () =>
      agentId === null
        ? NO_MESSAGES
        : ownRows === savedOwnRows
          ? savedOwn
          : noteStreamedTextRevisedList(subagentOwnRows(ownRows), savedOwn),
    [agentId, ownRows, savedOwn, savedOwnRows]
  )
  const unread = view?.unread === true
  const endingKey = useMemo(
    () =>
      nativeChatSubagentEndingKey(
        agentId === null || unread
          ? null
          : nativeChatSubagentEnding({ entry, handoff, rows: own, history })
      ),
    [agentId, entry, handoff, history, own, unread]
  )
  const endingRow = useMemo(() => {
    if (agentId === null) {
      return null
    }
    const ending = nativeChatSubagentEndingFromKey(endingKey)
    return ending === null
      ? null
      : nativeChatSubagentEndingMessage(
          agentId,
          ending,
          ending.kind === 'aside' ? asideText(ending.aside, t) : '',
          entry?.settledAt
        )
  }, [agentId, endingKey, entry?.settledAt, t])
  const savedMessages = useMemo(
    () =>
      agentId === null
        ? savedConversation
        : endingRow === null
          ? savedOwn
          : [...savedOwn, endingRow],
    [agentId, endingRow, savedConversation, savedOwn]
  )
  // Apart from the conversation, so the parent's live text leaves a subagent's view as it was.
  const ownMessages = useMemo(
    () =>
      agentId !== null && own === savedOwn
        ? savedMessages
        : noteStreamedTextRevisedList(
            endingRow === null ? own : [...own, endingRow],
            savedMessages
          ),
    [agentId, endingRow, own, savedMessages, savedOwn]
  )
  const messages = agentId === null ? conversation : ownMessages
  const heads = useMemo(
    () => nativeChatSubagentHeads(savedMessages, subagentStructure, entries, agentId),
    [agentId, entries, savedMessages, subagentStructure]
  )
  const open = view?.open
  const prompt = view?.prompt ?? handoff?.prompt
  const sheetWaiting = view?.sheet?.waiting
  const showNeedsYouLine =
    sheetWaiting !== undefined &&
    sheetWaiting !== agentId &&
    view?.sheet !== undefined &&
    !(view.sheet.presentation === 'beside' && sheetWaiting === null)
  return {
    agentId,
    open,
    /** Leads a subagent's transcript: what the main agent asked of it. */
    lead:
      agentId === null ? null : (
        <>
          {showNeedsYouLine && view?.sheet ? (
            <NativeChatSubagentNeedsYouLine
              label={
                sheetWaiting === null
                  ? null
                  : (entries.get(sheetWaiting)?.label ??
                    t('components.native-chat.subagents.unnamed', 'Subagent'))
              }
              onShow={() => view.sheet?.showWaiting(sheetWaiting)}
            />
          ) : null}
          {prompt ? <NativeChatSubagentPrompt agentId={agentId} prompt={prompt} /> : null}
        </>
      ),
    /** Drawn above a subagent's own transcript in its sheet. */
    header:
      agentId !== null && open && view?.sheet ? (
        <NativeChatSubagentSheetHeader
          chain={chain}
          entries={entries}
          subagentRows={subagentStructure}
          onOpen={open}
          controls={view.sheet}
        />
      ) : null,
    /** Below a subagent's transcript in its sheet, until its own waiting prompt takes the place. */
    footer:
      agentId !== null && view?.sheet && sheetWaiting !== agentId ? (
        <>
          {view.retryRead ? <NativeChatSubagentUnreadLine onRetry={view.retryRead} /> : null}
          <NativeChatSubagentReadOnlyBar entry={entry} />
        </>
      ) : null,
    /** Drawn above a subagent's own transcript where it opens in place (a bot group's turn). */
    bar:
      agentId !== null && open && !view?.sheet ? (
        <NativeChatSubagentViewBar
          chain={chain}
          entries={entries}
          subagentRows={subagentStructure}
          onOpen={open}
        />
      ) : null,
    inSheet: view?.sheet !== undefined,
    messages,
    heads,
    savedMessages,
    subagentStructure,
    pagesHistory: history === 'page',
    /** Names the transcript region: the conversation, or the subagent it shows. */
    regionLabel:
      agentId === null
        ? t('components.native-chat.transcriptLabel', 'Conversation')
        : (entry?.label ?? t('components.native-chat.subagents.unnamed', 'Subagent')),
    // A subagent's rows sit in the conversation's turns, so its view runs on the agent's own state.
    working:
      agentId === null
        ? isWorking
        : entry !== undefined && normalizeSubagentState(entry.state) === 'working'
  }
}
