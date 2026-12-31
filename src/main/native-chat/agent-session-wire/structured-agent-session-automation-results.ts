// Automation results the person saw as notes ride ahead of their next words, once, inside the
// serialized handover so two devices sending at once cannot both carry the same note.

import {
  AGENT_JOURNAL_THREAD_SCOPE,
  type AgentJournalMessageItem,
  type AgentJournalSubmission
} from '#shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '#shared/agent-session/journal/agent-session-journal-turn-scope'
import {
  agentSessionSendCarriesStoppedHistory,
  agentSessionSendDeliversStoppedHistory,
  messageWords,
  refusedBeforeWrite
} from '#shared/agent-session/lifecycle/stopping/agent-session-stopped-history'
import {
  automationResultNoteBody,
  automationResultNoteClientMessageId,
  automationResultsPreamble,
  automationResultNoteOf,
  sentPostContext,
  type AutomationResultNote
} from '#shared/bots/automations/bot-automation-result-note'
import { getNativeChatMessageTimeFormatter } from '#shared/native-chat/transcript/messages/native-chat-message-time'
import type { AgentSessionJournal } from '../agent-session-journal/store/journal-store'

type AutomationResultsJournal = Pick<AgentSessionJournal, 'appendItem'> & {
  reads: Pick<AgentSessionJournal['reads'], 'automationResultNotes'>
}

/** The newest posts one message tells the agent of; the older ones are read with them, untold. */
const MAX_POSTS = 5
const toldPosts = (notes: readonly AutomationResultNote[]) =>
  notes.filter((note) => note.outcome === 'sentHere').slice(-MAX_POSTS)

/** Only a person's words-only, turn-opening message carries anything ahead of its words. */
export function sendCarriesRideAlong(
  turnScope: AgentJournalTurnScope,
  personal: boolean,
  body: AgentJournalMessageItem
): boolean {
  return (
    turnScope.kind === 'thread' &&
    agentSessionSendDeliversStoppedHistory(personal, body) &&
    agentSessionSendCarriesStoppedHistory(body)
  )
}

/** Unread notes, those a refused send claimed, and those this send claimed (a fresh retry re-carries them).
 *  With attachments too: what is told of them is bounded, and the message may answer them. */
export async function carriedAutomationResults(
  journal: AutomationResultsJournal,
  turnScope: AgentJournalTurnScope,
  submission: AgentJournalSubmission,
  personal: boolean,
  body: AgentJournalMessageItem
): Promise<AutomationResultNote[]> {
  // Words that join a running turn may answer a post; a result waits for a turn of its own.
  if (!agentSessionSendDeliversStoppedHistory(personal, body)) {
    return []
  }
  // Results from before a context clear belong to the conversation the agent no longer has.
  const { items, submissions } = await journal.reads.automationResultNotes()
  const refused = (carrierId: string) => {
    const carrier = submissions.find((send) => send.clientMessageId === carrierId)
    return carrier !== undefined && refusedBeforeWrite(carrier)
  }
  const owed = items.flatMap(({ body: item }) => {
    const note = item.kind === 'status' ? automationResultNoteOf(item) : null
    return note &&
      (note.readWith === undefined ||
        note.readWith === submission.clientMessageId ||
        refused(note.readWith))
      ? [note]
      : []
  })
  const posts = owed.filter((note) => note.outcome === 'sentHere').sort((a, b) => a.at - b.at)
  const results = owed.filter((note) => note.outcome !== 'sentHere')
  return [...(turnScope.kind === 'thread' ? results : []), ...posts]
}

/** Revise each note as read with this send before the provider sees it: at most once to the agent. */
export async function markAutomationResultsRead(
  journal: AutomationResultsJournal,
  notes: readonly AutomationResultNote[],
  clientMessageId: string,
  fence: number
): Promise<void> {
  const told = toldPosts(notes)
  for (const note of notes) {
    const untold = note.outcome === 'sentHere' && !told.includes(note) ? true : undefined
    if (note.readWith === clientMessageId && note.untold === untold) {
      continue
    }
    const read = { ...note, readWith: clientMessageId, untold }
    await journal.appendItem(
      { provider: 'orca', clientMessageId: automationResultNoteClientMessageId(note.runId) },
      automationResultNoteBody(read),
      { fence, turnScope: AGENT_JOURNAL_THREAD_SCOPE }
    )
  }
}

/** What the agent is told of `notes`, an earlier day's by its date; nothing when there are none. */
export function automationResultsRideAlong(notes: readonly AutomationResultNote[]): string[] {
  const time = (at: number) => getNativeChatMessageTimeFormatter().format(new Date(at))
  const posts = toldPosts(notes)
  const results = notes.filter((note) => note.outcome !== 'sentHere')
  return [
    ...(results.length > 0 ? [automationResultsPreamble(results, time)] : []),
    ...posts.map(sentPostContext)
  ]
}

/** A words-only send with `parts` ahead of its words, each on its own paragraph. */
export function withRideAlong(
  body: AgentJournalMessageItem,
  parts: readonly string[]
): AgentJournalMessageItem {
  if (parts.length === 0) {
    return body
  }
  if (body.blocks.some((block) => block.type !== 'text' || block.audioPath)) {
    return { ...body, blocks: [{ type: 'text', text: parts.join('\n\n') }, ...body.blocks] }
  }
  return { ...body, blocks: [{ type: 'text', text: [...parts, messageWords(body)].join('\n\n') }] }
}
