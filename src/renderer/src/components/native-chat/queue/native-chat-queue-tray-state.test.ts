import { expect, it } from 'vitest'
import { nativeChatQueueTrayState } from './native-chat-queue-tray-state'
import { queuedMessagesClearOutcome } from './native-chat-queue-clear-outcome'
import {
  queuedMessagesClearTargets,
  type QueuedMessageCard
} from '../../../../../shared/agent-session/view/structured-agent-session-queued-cards'
import { composerQueuedCards } from '../../../../../shared/agent-session/view/structured-agent-session-waiting-agent-mail'
import type { NativeChatMessage } from '../../../../../shared/native-chat/native-chat-types'

const stopped = { reason: 'stopped' }
const failed = { reason: 'failed' }
const limit = (autoResumes: boolean, waiting = true) => ({ autoResumes, waiting })

it('never draws a header without rows, whatever holds the mail the transcript draws', () => {
  for (const pause of [null, stopped, failed]) {
    for (const usageLimit of [null, limit(true), limit(false)]) {
      expect(nativeChatQueueTrayState({ count: 0, pause, usageLimit })).toEqual({ kind: 'hidden' })
    }
  }
})

it('lets the usage-limit card own the wait: no Paused, no Resume, whatever the pause', () => {
  for (const pause of [null, stopped, failed]) {
    expect(nativeChatQueueTrayState({ count: 3, pause, usageLimit: limit(true) })).toEqual({
      kind: 'limit',
      autoResumes: true,
      waiting: true
    })
    expect(nativeChatQueueTrayState({ count: 1, pause, usageLimit: limit(false) })).toEqual({
      kind: 'limit',
      autoResumes: false,
      waiting: true
    })
    // Past the reset, rows may send again; the card's Continue still owns the queue.
    expect(nativeChatQueueTrayState({ count: 1, pause, usageLimit: limit(false, false) })).toEqual({
      kind: 'limit',
      autoResumes: false,
      waiting: false
    })
  }
})

it('names why other pauses hold the queue, and keeps a newer host reason as a plain pause', () => {
  expect(nativeChatQueueTrayState({ count: 3, pause: stopped, usageLimit: null })).toEqual({
    kind: 'paused',
    reason: 'stopped'
  })
  expect(nativeChatQueueTrayState({ count: 1, pause: failed, usageLimit: null })).toEqual({
    kind: 'paused',
    reason: 'failed'
  })
  expect(
    nativeChatQueueTrayState({ count: 1, pause: { reason: 'later' }, usageLimit: null })
  ).toEqual({ kind: 'paused', reason: null })
  expect(nativeChatQueueTrayState({ count: 2, pause: null, usageLimit: null })).toEqual({
    kind: 'queued'
  })
})

const card = (messageId: string, hold: QueuedMessageCard['hold'] = 'turn') => ({ messageId, hold })
// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: composerQueuedCards reads only queuedMessageId.
const mailRow = (id: string) => ({ queuedMessageId: id }) as NativeChatMessage
const idle = { editing: false, inFlight: new Set<string>() }

it('Clear takes every card the tray holds, never mail the transcript draws', () => {
  const held = [card('mail'), card('mine'), card('folded'), card('edited-mail')]
  const mail = [mailRow('mail'), mailRow('edited-mail')]
  expect(
    queuedMessagesClearTargets(composerQueuedCards(held, mail, undefined).cards, idle)
  ).toEqual({ messageIds: ['mine', 'folded'], capable: true })
})

it('Clear waits while an editor is open, a card is sending or acted on, or the tray is empty', () => {
  const mail = [mailRow('mail')]
  const hosting = composerQueuedCards([card('mail'), card('mine')], mail, 'mail').cards
  expect(queuedMessagesClearTargets(hosting, { ...idle, editing: true }).capable).toBe(false)
  // Once the editor closes the mail goes back to the transcript, and Clear leaves it there.
  expect(
    queuedMessagesClearTargets(
      composerQueuedCards([card('mail'), card('mine')], mail, undefined).cards,
      idle
    )
  ).toEqual({ messageIds: ['mine'], capable: true })
  expect(queuedMessagesClearTargets([card('mine'), card('next', 'sending')], idle).capable).toBe(
    false
  )
  expect(
    queuedMessagesClearTargets([card('mine')], { ...idle, inFlight: new Set(['mine']) }).capable
  ).toBe(false)
  expect(queuedMessagesClearTargets([], idle).capable).toBe(false)
})

const done = (deleted = true) =>
  ({
    status: 'fulfilled',
    value: {
      kind: 'done',
      value: deleted
        ? { deleted, messageId: 'm' }
        : { deleted, messageId: 'm', disposition: 'dispatched' }
    }
  }) as const

it('a Clear that left messages behind says so, whether a delete was refused or threw', () => {
  const refused = {
    status: 'fulfilled',
    value: { kind: 'not-done', notice: 'Not now.', failure: {} }
  } as const
  const threw = { status: 'rejected', reason: new Error('lost') } as const
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: fixture settled results of the delete writes.
  const outcome = (results: unknown[]) => queuedMessagesClearOutcome(results as never)
  expect(outcome([done(), done()])).toEqual({
    cleared: true,
    dispatched: false,
    notice: null,
    partial: false
  })
  expect(outcome([done(), threw])).toEqual({
    cleared: false,
    dispatched: false,
    notice: null,
    partial: true
  })
  expect(outcome([threw, refused])).toEqual({
    cleared: false,
    dispatched: false,
    notice: 'Not now.',
    partial: false
  })
  expect(outcome([done(false)])).toEqual({
    cleared: false,
    dispatched: true,
    notice: null,
    partial: false
  })
})
