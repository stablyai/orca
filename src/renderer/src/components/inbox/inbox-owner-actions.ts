// Everything the owner does from the Inbox, sent to this computer's runtime; an entry dealt with leaves the
// feed at once, ahead of the next read.
import { emitOwnerInboxChangedWindowEvent } from '@/lib/owner-inbox-changed-window-event'
import { ANY_WORKSPACE_CHANGE } from '../../../../shared/owner-inbox/owner-inbox-entry'
import { settleInboxEntry } from './inbox-entry-store'
import { answerQuestion, dismissQuestion, questionRefusalCode } from './inbox-owner-calls'
import type { InboxFeedItem } from './use-inbox-feed'

export type InboxOwnerActions = {
  answer: (item: InboxFeedItem, text: string) => Promise<void>
  dismiss: (item: InboxFeedItem) => Promise<void>
}

// A question the agent reworded is read again, so the card shows what the owner now answers.
const rereadIfChanged = (failure: unknown): never => {
  if (questionRefusalCode(failure) === 'question_changed') {
    emitOwnerInboxChangedWindowEvent(ANY_WORKSPACE_CHANGE)
  }
  throw failure
}

export function inboxOwnerActions(): InboxOwnerActions {
  return {
    answer: ({ entry }, text) =>
      answerQuestion(entry.id, entry.revision, text).then(settleInboxEntry).catch(rereadIfChanged),
    dismiss: ({ entry }) =>
      dismissQuestion(entry.id, entry.revision).then(settleInboxEntry).catch(rereadIfChanged)
  }
}
