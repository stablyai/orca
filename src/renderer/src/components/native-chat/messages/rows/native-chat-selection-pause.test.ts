import { expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../../../shared/agent-session/failures/agent-session-failure-words'
import { agentJournalSubmissionKey } from '../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { structuredAgentSessionDeliveryNotices } from '../../session/structured/delivery/structured-agent-session-delivery-notices'
import {
  queuedMessagePausedAction,
  queuedMessagePausedPresentation
} from '../../queue/native-chat-queued-paused-card'
import { nativeChatSelectionPauseButton } from './native-chat-selection-pause'
import { readerUsageLimitResetWords } from '../notices/agent-session-reader-reset-words'

const paused = (which: 'model' | 'effort') =>
  agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: { which, model: 'Gemini 4 Neon', ...(which === 'effort' ? { effort: 'High' } : {}) }
  })

// A paused send's line carries which picker its button opens, from the host's fact.
it.each(['model', 'effort'] as const)('a %s pause’s button opens that picker', (which) => {
  const notices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [
      {
        clientMessageId: 'd1',
        fence: 1,
        payloadFingerprint: 'd1',
        dispatchState: 'rejected',
        providerItemId: null,
        ...agentSessionFailureWords(paused(which), { surface: 'rejection' }),
        submittedAt: 1,
        resolvedAt: 2,
        handoverRecorded: true
      }
    ],
    agentName: 'Antigravity',
    startFailures: []
  })
  const notice = notices.get(agentJournalSubmissionKey('d1'))
  const pick = notice && 'selectionPick' in notice ? notice.selectionPick : undefined
  expect(pick).toBe(which)
  const open = vi.fn()
  nativeChatSelectionPauseButton(pick!, open).onClick()
  expect(open).toHaveBeenCalledWith(which)
})

it('a paused queued card leads with what sends it; other cards keep their reason', () => {
  const card = (fact: ReturnType<typeof agentSessionFailureFact>) => ({
    hold: 'returned' as const,
    returnedRejection: fact
  })
  expect(queuedMessagePausedAction(card(paused('model')))).toBe('Pick another model to send.')
  expect(queuedMessagePausedAction(card(paused('effort')))).toBe('Pick another effort to send.')
  expect(queuedMessagePausedAction(card(agentSessionFailureFact('notSignedIn')))).toBeNull()
})

// The reader rewords a paused send from its fact, whatever clock the host wrote its text on.
it('words a pause’s reset on the reader’s clock, not the host text', () => {
  const resetsAt = Date.UTC(2026, 11, 8, 6, 43)
  const fact = agentSessionFailureFact('selectionUnavailableAfterSignInChange', {
    selection: { which: 'model', model: 'Gemini 4 Neon', resetsAt }
  })
  const words = agentSessionFailureWords(fact, {
    surface: 'rejection',
    usageLimitReset: () => 'a host clock'
  })
  expect(words.reason).toContain('a host clock')
  const notices = structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions: [
      {
        clientMessageId: 'd1',
        fence: 1,
        payloadFingerprint: 'd1',
        dispatchState: 'rejected',
        providerItemId: null,
        ...words,
        submittedAt: 1,
        resolvedAt: 2,
        handoverRecorded: true
      }
    ],
    agentName: 'Antigravity',
    startFailures: []
  })
  const notice = notices.get(agentJournalSubmissionKey('d1'))
  const text = notice && 'text' in notice ? notice.text : ''
  expect(text).toContain(readerUsageLimitResetWords(resetsAt))
  expect(text).not.toContain('a host clock')
})

// On a narrow dock with a mouse a retryable caption gives way to Retry; a paused card's way out never does.
it('a paused card keeps its way out visible, and Retry gives the reason then the way out', () => {
  const reason = 'Gemini 4 Neon is unavailable until 10:43 PM.'
  const card = { hold: 'returned' as const, returnedRejection: paused('model') }
  expect(
    queuedMessagePausedPresentation({
      reason,
      pausedAction: queuedMessagePausedAction(card),
      retries: true,
      waitsForAgent: false
    })
  ).toEqual({
    captionYieldsWhenNarrow: false,
    captionWraps: true,
    retryHint: `${reason} Pick another model to send.`,
    expandedReason: reason
  })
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
  ).toEqual({
    captionYieldsWhenNarrow: true,
    captionWraps: false,
    retryHint: 'Not sent',
    expandedReason: null
  })
})
