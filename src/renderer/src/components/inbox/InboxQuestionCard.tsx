import { useMemo, useState } from 'react'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { botItemQuestionShape } from '../../../../shared/bots/bot-item-ask'
import type { QuestionEntry } from '../../../../shared/owner-inbox/owner-inbox-entry'
import { BotItemNeedsYouTag } from '../bots/items/BotItemNeedsYouTag'
import { BotItemQuestionLines } from '../bots/items/BotItemQuestionLines'
import { INBOX_CARD_REPLIES, InboxCard, InboxMarkdown } from './InboxCard'
import { InboxAnswerField } from './InboxAnswerField'
import { InboxAvatar } from './InboxAvatar'
import { inboxModelLabel } from './inbox-model-label'
import { InboxCloseButton } from './InboxCloseButton'
import { otherDraftRevision, rememberOtherDraftRevision } from './inbox-other-draft-revisions'
import { questionRefusalCode } from './inbox-owner-calls'
import { useOwnerAction } from './use-owner-action'

function useQuestionShape(entry: QuestionEntry) {
  return useMemo(() => {
    const asked = botItemQuestionShape({
      ask: entry.ask ?? { questions: [{ prompt: entry.title, options: [] }] }
    })
    // The card draws the body itself, above the replies.
    return { body: '', decisions: asked.decisions.slice(0, 1) }
  }, [entry.ask, entry.title])
}

/** What the owner is told when the agent changed the question; their typed text stays only if there is one. */
function changedText(t: Translate, hasDraft: boolean): string {
  return hasDraft
    ? t(
        'inbox.questionChangedKept',
        'The agent changed this question. Read it again, then send; your text is kept.'
      )
    : t('inbox.questionChanged', 'The agent changed this question. Read it again, then answer.')
}

/** The refusals the host gives for its own reasons, in the owner's words; any other failure shows as it came. */
function refusalOf(failure: unknown, t: Translate, hasDraft: boolean): unknown {
  const code = questionRefusalCode(failure)
  if (code === 'question_changed') {
    return new Error(changedText(t, hasDraft))
  }
  return code === 'asker_unavailable'
    ? new Error(
        t(
          'inbox.askerUnavailable',
          'The agent that asked is no longer running here, so it cannot get your answer. The question stays open.'
        )
      )
    : failure
}

/** An open question: its context, quick replies and free text, and a cross that archives it unanswered. */
export function InboxQuestionCard({
  entry,
  session,
  onAnswer,
  onDismiss
}: {
  entry: QuestionEntry
  /** Where the question came from, as the Inbox labels its source; shown as the card's author. */
  session: string
  onAnswer: (text: string) => Promise<unknown>
  /** Archives it unanswered. */
  onDismiss: () => Promise<unknown>
}): React.JSX.Element {
  const t = useTranslate()
  const shape = useQuestionShape(entry)
  const [draft, setDraft] = useState<string | null>(null)
  // The wording each typed answer was started on: text typed for an old one is not sent as the answer to a new one.
  const [draftRevision, setDraftRevision] = useState(entry.revision)
  // Null: restored words whose wording is unknown, held back as stale on their first send.
  const [otherRevision, setOtherRevision] = useState(() => otherDraftRevision(entry.id))
  const [reworded, setReworded] = useState(false)
  const { doing, error, run } = useOwnerAction<'answer' | 'archive'>()

  const changeDraft = (value: string | null): void => {
    if (draft === null && value !== null) {
      setDraftRevision(entry.revision)
    }
    setReworded(false)
    setDraft(value)
  }
  // Text typed on an older wording is held back once, so the owner reads the new one; sending again goes through.
  const heldBackAsStale = (
    startedOn: number | null,
    readAgain: (revision: number) => void
  ): boolean => {
    if (startedOn === entry.revision) {
      setReworded(false)
      return false
    }
    readAgain(entry.revision)
    setReworded(true)
    return true
  }
  const sendDraft = (text: string): void => {
    if (!heldBackAsStale(draftRevision, setDraftRevision)) {
      answer(text, true)
    }
  }

  // `typed`: the words stay on the card until the answer is taken, so a failure costs no retyping.
  const answer = (text: string, typed: boolean): void => {
    const words = text.trim()
    if (words && doing === null) {
      run('answer', () =>
        onAnswer(words).catch((failure: unknown) => {
          throw refusalOf(failure, t, typed)
        })
      )
    }
  }

  const shownError = reworded ? changedText(t, true) : error

  return (
    <InboxCard
      role="article"
      aria-label={entry.title}
      data-inbox-question={entry.id}
      avatar={<InboxAvatar />}
      source={session}
      model={inboxModelLabel(entry)}
      tag={<BotItemNeedsYouTag />}
      at={entry.createdAt}
      title={entry.title}
      workspaceId={entry.worktreeId}
      action={
        <InboxCloseButton
          label={t('inbox.archiveUnanswered', 'Archive without answering')}
          disabled={doing !== null}
          onClose={() => {
            setReworded(false)
            run('archive', () =>
              onDismiss().catch((failure: unknown) => {
                throw refusalOf(failure, t, draft !== null)
              })
            )
          }}
        />
      }
    >
      {entry.body.trim() ? <InboxMarkdown text={entry.body} /> : null}
      <fieldset disabled={doing !== null} className={INBOX_CARD_REPLIES}>
        <BotItemQuestionLines
          shape={shape}
          askId={entry.id}
          waiting
          shownTitle={entry.title}
          actions={{
            send: (text) => {
              setReworded(false)
              answer(text, draft !== null)
            },
            sendOther: (words) => {
              if (
                !heldBackAsStale(otherRevision, (revision) => {
                  setOtherRevision(revision)
                  rememberOtherDraftRevision(entry.id, revision)
                })
              ) {
                answer(words, true)
              }
              return false
            },
            otherEdited: (starting) => {
              setReworded(false)
              if (starting) {
                setOtherRevision(entry.revision)
                rememberOtherDraftRevision(entry.id, entry.revision)
              }
            },
            edit: changeDraft,
            type: (words) => changeDraft(words ?? ''),
            restore: () => false,
            otherDraftsScope: (askId) => `inbox-other:${askId}`
          }}
        />
        {draft !== null ? (
          <InboxAnswerField value={draft} onChange={changeDraft} onSend={sendDraft} />
        ) : null}
      </fieldset>
      {shownError ? (
        <p role="alert" className="text-xs text-destructive">
          {shownError}
        </p>
      ) : null}
    </InboxCard>
  )
}
