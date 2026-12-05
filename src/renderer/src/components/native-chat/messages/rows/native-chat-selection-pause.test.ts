import { expect, it, vi } from 'vitest'
import { agentSessionFailureWords } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionDeliveryNotices } from '../../session/structured/delivery/structured-agent-session-delivery-notices'
import {
  queuedMessagePausedAction,
  queuedMessagePausedDetail,
  queuedMessagePausedPresentation
} from '../../queue/native-chat-queued-paused-card'
import { queuedMessageHeaderCaption } from '../../queue/native-chat-queued-card-caption'
import type { QueuedMessageCard } from '../../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import {
  agentSessionFailureFact,
  providerDiagnostic,
  type SubmissionRejectionFact
} from '../../../../../../shared/agent-session/failures/agent-session-failure'
import {
  nativeChatSelectionPauseButton,
  nativeChatSelectionPickerOpens
} from './native-chat-selection-pause'
import { readerUsageLimitResetWords } from '../notices/agent-session-reader-reset-words'

const paused = (which: 'model' | 'effort') =>
  agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: { which, model: 'Gemini 4 Neon', ...(which === 'effort' ? { effort: 'High' } : {}) }
  })

const RESETS_AT = Date.UTC(2026, 11, 8, 6, 43)
/** A time as the sentence keeps it on one line. */
const unbroken = (words: string | null) => (words ?? '').replace(/(\d) (?=\p{L})/gu, '$1\u00a0')

const rejected = (fact: SubmissionRejectionFact) =>
  structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [
      {
        clientMessageId: 'd1',
        fence: 1,
        payloadFingerprint: 'd1',
        dispatchState: 'rejected',
        providerItemId: null,
        // The host's own clock, which no reader repeats.
        ...agentSessionFailureWords(fact, {
          surface: 'rejection',
          usageLimitReset: () => 'a host clock'
        }),
        submittedAt: 1,
        resolvedAt: 2,
        handoverRecorded: true
      }
    ],
    agentName: 'Antigravity',
    startFailures: []
  }).get(agentJournalSubmissionKey('d1'))

const returnedCard = (fact: SubmissionRejectionFact): QueuedMessageCard => {
  const words = agentSessionFailureWords(fact, { surface: 'rejection' })
  return {
    messageId: 'c1',
    position: 0,
    state: 'returned',
    hold: 'returned',
    text: 'Polish the picker.',
    returnedReason: words.reason,
    returnedRejection: words.rejection
  }
}

// A paused send's line carries which picker its button opens, from the host's fact. With the
// button it says only why; without one (no picker), its words name the way out.
it.each(['model', 'effort'] as const)('a %s pause’s button opens that picker', (which) => {
  const notice = rejected(paused(which))
  const pause = notice && 'selectionPause' in notice ? notice.selectionPause : undefined
  expect(pause?.pick).toBe(which)
  const open = vi.fn()
  nativeChatSelectionPauseButton(pause!.pick, open).onClick()
  expect(open).toHaveBeenCalledWith(which)
  const wayOut = `Pick another ${which} to send.`
  expect(pause?.reason).not.toContain(wayOut)
  expect(notice && 'text' in notice ? notice.text : '').toBe(`${pause?.reason} ${wayOut}`)
})

// The reader rewords a paused send from its fact, whatever clock the host wrote its text on.
it('words a pause’s reset on the reader’s clock, not the host text', () => {
  const notice = rejected(
    agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
      selection: { which: 'model', model: 'Gemini 4 Neon', resetsAt: RESETS_AT }
    })
  )
  const text = notice && 'text' in notice ? notice.text : ''
  expect(text).toContain(unbroken(readerUsageLimitResetWords(RESETS_AT)))
  expect(text).not.toContain('a host clock')
})

// The owner's requirement: a paused card's visible caption gives the reason and reset, then the way out.
it('a paused card’s caption names the model and the reader-clock reset, then the way out', () => {
  const caption = queuedMessageHeaderCaption(
    returnedCard(
      agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
        selection: { which: 'model', model: 'Gemini 4 Neon', resetsAt: RESETS_AT }
      })
    ),
    'Antigravity'
  )
  expect(caption?.reason).toContain('Gemini 4 Neon')
  expect(caption?.reason).toContain(unbroken(readerUsageLimitResetWords(RESETS_AT)))
  expect(caption?.action).toBe('Pick another model to send.')
  expect(caption?.text).toBe(`${caption?.reason} Pick another model to send.`)
  // Any other returned card keeps its one caption.
  const signedOut = queuedMessageHeaderCaption(
    returnedCard(agentSessionFailureFact('notSignedIn')),
    'Antigravity'
  )
  expect(signedOut?.action).toBeNull()
  expect(signedOut?.reason).toBe(signedOut?.text)
})

// On a narrow dock with a mouse a retryable caption gives way to Retry; a paused card's way out never does.
it('a paused card keeps its caption on a narrow dock, and Retry gives the reason then the way out', () => {
  const reason = 'Gemini 4 Neon is unavailable until 10:43 PM.'
  const pausedCard = { hold: 'returned' as const, returnedRejection: paused('model') }
  expect(
    queuedMessagePausedPresentation({
      reason,
      pausedAction: queuedMessagePausedAction(pausedCard),
      retries: true,
      waitsForAgent: false
    })
  ).toEqual({ captionYieldsWhenNarrow: false, retryHint: `${reason} Pick another model to send.` })
  const signedOut = {
    hold: 'returned' as const,
    returnedRejection: agentSessionFailureFact('notSignedIn')
  }
  expect(
    queuedMessagePausedPresentation({
      reason: 'Not sent',
      pausedAction: queuedMessagePausedAction(signedOut),
      retries: true,
      waitsForAgent: false
    })
  ).toEqual({ captionYieldsWhenNarrow: true, retryHint: 'Not sent' })
})

// The agent's own refusal reaches Details on the delivery line and on the card.
it('a pause’s Details carry the agent’s own words', () => {
  const fact = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    detail: providerDiagnostic('Model not available on this key', 'person'),
    selection: { which: 'model', model: 'Gemini 4 Neon' }
  })
  const notice = rejected(fact)
  expect(notice && 'detail' in notice ? notice.detail : undefined).toContain(
    'Model not available on this key'
  )
  expect(queuedMessagePausedDetail({ hold: 'returned', returnedRejection: fact })).toContain(
    'Model not available on this key'
  )
})

// The button is offered only where the picker opens; otherwise the line's words name the way out.
it('offers the picker only where it opens', () => {
  const model = { category: 'model' as const, settable: true, transport: 'catalog' as const }
  expect(nativeChatSelectionPickerOpens([model], false)).toBe(true)
  expect(nativeChatSelectionPickerOpens([model], true)).toBe(false)
  expect(nativeChatSelectionPickerOpens([{ ...model, transport: 'agent-session' }], true)).toBe(
    true
  )
  expect(nativeChatSelectionPickerOpens([], false)).toBe(false)
})
