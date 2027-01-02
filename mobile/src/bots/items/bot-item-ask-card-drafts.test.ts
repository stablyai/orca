import { createElement, useEffect } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import type { BotItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import {
  botItemHeldAnswer,
  type BotItemHeldAnswers
} from '#shared/bots/items/bot-item-held-answers'
import {
  botItemReplyTargetKey,
  sessionBotItemReplyTargets
} from '#shared/bots/items/bot-item-reply-target'
import { botItemHeldAnswersScope } from '#shared/bots/items/use-bot-item-question-steps'
import { resetDurableDraftRowsForTests } from '../../drafts/durable-draft-rows'
import { ASK_OTHER_PICK } from '../../session/native-chat/input/prompts/use-mobile-native-chat-ask-answers'
import {
  botItemAskCardDraftsClock,
  botItemAskCardKey,
  captureBotItemAnswer,
  nextBotItemListReadSeq,
  readBotItemAskCardDraft,
  retireClosedBotItemAskCardDrafts,
  saveBotItemAskCardDraft,
  useSavedBotItemAskCard,
  type ListedBotItem
} from './bot-item-ask-card-drafts'
import {
  readPhoneBotItemHeldAnswers,
  retireClosedPhoneBotItemHeldAnswers,
  useBotItemHeldAnswers
} from './use-phone-bot-item-question-steps'

const REPLY_TARGET = '{"bound":{"id":"e10:0","explicit":false},"wasEmpty":false,"hidden":null}'
const ZERO_OPEN_COUNTS = { planned: 0, working: 0, waiting: 0, needs_you: 0 }

afterEach(() => {
  resetDurableDraftRowsForTests()
})

function OnPageCard({ itemKey }: { itemKey: string }) {
  useSavedBotItemAskCard(itemKey)
  return null
}

function HeldHarness({
  scopeKey,
  shape,
  holdRef
}: {
  scopeKey: string
  shape: BotItemQuestionShape
  holdRef: { current: ((answers: BotItemHeldAnswers) => void) | null }
}) {
  const { hold } = useBotItemHeldAnswers(scopeKey, shape)
  useEffect(() => {
    holdRef.current = hold
  }, [hold, holdRef])
  return null
}

it('retires absent drafts on 2nd open-complete read; explicit done retires on 1st', async () => {
  const hostKey = 'host-1\nlocal'
  const botId = 'bot-1'
  const key = (uid: string) => botItemAskCardKey(hostKey, botId, uid)
  const target = (uid: string) => botItemReplyTargetKey(key(uid))

  saveBotItemAskCardDraft(key('gone'), 'e10', { '0': { picks: [0], other: '' } })
  sessionBotItemReplyTargets.write(target('gone'), REPLY_TARGET)
  saveBotItemAskCardDraft(key('closedNow'), 'e10', { '0': { picks: [0], other: '' } })
  sessionBotItemReplyTargets.write(target('closedNow'), REPLY_TARGET)
  saveBotItemAskCardDraft(key('openPage'), 'e10', { '0': { picks: [0], other: '' } })
  const recording = captureBotItemAnswer(key('recording'), 'e10', '0', null, Symbol())

  let renderer!: ReturnType<typeof create>
  try {
    await act(async () => {
      renderer = create(createElement(OnPageCard, { itemKey: key('openPage') }))
    })
    const askedAt = botItemAskCardDraftsClock()
    saveBotItemAskCardDraft(key('newer'), 'e10', { '0': { picks: [0], other: '' } })

    // Salvaged-count mismatch, empty `{}` parse fallback, and scoped reads keep absent drafts.
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, { needs_you: 1 })
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, {})
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt)
    expect(readBotItemAskCardDraft(key('gone'), 'e10')).toBeDefined()
    expect(sessionBotItemReplyTargets.read(target('gone'))).toBe(REPLY_TARGET)

    // 1st open-complete read retires explicit done now and holds absent drafts for a 2nd read.
    const doneRow: ListedBotItem[] = [{ uid: 'closedNow', status: 'done' }]
    retireClosedBotItemAskCardDrafts(hostKey, botId, doneRow, askedAt, { done: 1 })
    expect(readBotItemAskCardDraft(key('closedNow'), 'e10')).toBeUndefined()
    expect(sessionBotItemReplyTargets.read(target('closedNow'))).toBe('')
    expect(readBotItemAskCardDraft(key('gone'), 'e10')).toBeDefined()
    expect(sessionBotItemReplyTargets.read(target('gone'))).toBe(REPLY_TARGET)

    // A non-open-complete read resets the single-miss mark so two clean reads are required.
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, {})
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS)
    expect(readBotItemAskCardDraft(key('gone'), 'e10')).toBeDefined()

    // 2nd consecutive open-complete read retires absent draft; keeps onPage, askedAt, recording.
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS)
    expect(readBotItemAskCardDraft(key('gone'), 'e10')).toBeUndefined()
    expect(sessionBotItemReplyTargets.read(target('gone'))).toBe('')
    expect(readBotItemAskCardDraft(key('openPage'), 'e10')).toBeDefined()
    expect(readBotItemAskCardDraft(key('newer'), 'e10')).toBeDefined()
    expect(readBotItemAskCardDraft(key('recording'), 'e10')).toEqual({})
  } finally {
    recording.release?.()
    await act(async () => renderer.unmount())
  }
})

it('retires replaced needs_you drafts only without words and preserves reply targets', () => {
  const hostKey = 'host-2\nlocal'
  const botId = 'bot-2'
  const key = (uid: string) => botItemAskCardKey(hostKey, botId, uid)
  const target = (uid: string) => botItemReplyTargetKey(key(uid))
  const decisions = [{ question: 'Ship?', replies: [{ label: 'Yes', recommended: false }] }]

  saveBotItemAskCardDraft(key('pickOnly'), 'e10', { '0': { picks: [0], other: '' } })
  sessionBotItemReplyTargets.write(target('pickOnly'), REPLY_TARGET)
  saveBotItemAskCardDraft(key('withWords'), 'e10', {
    '0': { picks: [ASK_OTHER_PICK], other: 'Wait for QA' }
  })
  sessionBotItemReplyTargets.write(target('withWords'), REPLY_TARGET)
  saveBotItemAskCardDraft(key('working'), 'e10', { '1': { picks: [0], other: '' } })
  saveBotItemAskCardDraft(key('prose'), 'e10', { '0': { picks: [0], other: '' } })

  const askedAt = botItemAskCardDraftsClock()
  retireClosedBotItemAskCardDrafts(
    hostKey,
    botId,
    [
      { uid: 'pickOnly', status: 'needs_you', question: { eventId: 'e12', text: 'Q', decisions } },
      { uid: 'withWords', status: 'needs_you', question: { eventId: 'e12', text: 'Q', decisions } },
      { uid: 'working', status: 'working', question: null },
      { uid: 'prose', status: 'needs_you', question: { eventId: 'e12', text: 'Status?' } }
    ],
    askedAt,
    { needs_you: 3, working: 1 }
  )

  expect(readBotItemAskCardDraft(key('pickOnly'), 'e10')).toBeUndefined()
  expect(sessionBotItemReplyTargets.read(target('pickOnly'))).toBe(REPLY_TARGET)
  expect(readBotItemAskCardDraft(key('withWords'), 'e10')).toBeDefined()
  expect(sessionBotItemReplyTargets.read(target('withWords'))).toBe(REPLY_TARGET)
  expect(readBotItemAskCardDraft(key('working'), 'e10')).toBeDefined()
  expect(readBotItemAskCardDraft(key('prose'), 'e10')).toBeDefined()
})

async function holdOffPageAnswers(
  itemKey: string,
  askId: string,
  decisions: BotItemQuestionShape['decisions']
): Promise<void> {
  const holdRef: { current: ((answers: BotItemHeldAnswers) => void) | null } = { current: null }
  let renderer!: ReturnType<typeof create>
  let mounted = false
  try {
    await act(async () => {
      renderer = create(
        createElement(HeldHarness, {
          scopeKey: botItemHeldAnswersScope(itemKey, askId),
          shape: { body: '', decisions },
          holdRef
        })
      )
      mounted = true
    })
    expect(holdRef.current).not.toBeNull()
    await act(async () => {
      holdRef.current?.([botItemHeldAnswer('Custom'), null])
    })
    await act(async () => renderer.unmount())
    mounted = false
  } finally {
    if (mounted) {
      await act(async () => renderer.unmount())
    }
  }
}

it('retires loaded off-page held answers only when closed, not when replaced', async () => {
  const hostKey = 'host-3\nlocal'
  const botId = 'bot-3'
  const itemKey = botItemAskCardKey(hostKey, botId, 'legacy')
  const target = botItemReplyTargetKey(itemKey)
  const decisions = [
    { question: 'Env?', replies: [{ label: 'Prod', recommended: false }] },
    { question: 'Tag?', replies: [{ label: 'v1', recommended: false }] }
  ]
  await holdOffPageAnswers(itemKey, 'e10', decisions)
  sessionBotItemReplyTargets.write(target, REPLY_TARGET)
  expect(readPhoneBotItemHeldAnswers(itemKey, 'e10')).not.toBe('')

  const askedAt = botItemAskCardDraftsClock()
  const nextAsk = { eventId: 'e12', text: 'Q', decisions }
  const replaced: ListedBotItem[] = [{ uid: 'legacy', status: 'needs_you', question: nextAsk }]
  retireClosedPhoneBotItemHeldAnswers(hostKey, botId, replaced, askedAt, { needs_you: 1 })
  expect(readPhoneBotItemHeldAnswers(itemKey, 'e10')).not.toBe('')
  expect(sessionBotItemReplyTargets.read(target)).toBe(REPLY_TARGET)

  const closed: ListedBotItem[] = [{ uid: 'legacy', status: 'done' }]
  retireClosedPhoneBotItemHeldAnswers(hostKey, botId, closed, askedAt, { done: 1 })
  expect(readPhoneBotItemHeldAnswers(itemKey, 'e10')).toBe('')
  expect(sessionBotItemReplyTargets.read(target)).toBe('')
})

it('ignores stale list replies older than a newer applied read', async () => {
  const hostKey = 'host-4\nlocal'
  const botId = 'bot-4'
  const cardKey = botItemAskCardKey(hostKey, botId, 'reopenedCard')
  const cardTarget = botItemReplyTargetKey(cardKey)
  const heldKey = botItemAskCardKey(hostKey, botId, 'reopenedHeld')
  const heldTarget = botItemReplyTargetKey(heldKey)
  const decisions = [
    { question: 'Env?', replies: [{ label: 'Prod', recommended: false }] },
    { question: 'Tag?', replies: [{ label: 'v1', recommended: false }] }
  ]

  saveBotItemAskCardDraft(cardKey, 'e10', { '0': { picks: [ASK_OTHER_PICK], other: 'Keep me' } })
  sessionBotItemReplyTargets.write(cardTarget, REPLY_TARGET)
  await holdOffPageAnswers(heldKey, 'e10', decisions)
  sessionBotItemReplyTargets.write(heldTarget, REPLY_TARGET)

  const askedAt = botItemAskCardDraftsClock()
  const stale1 = nextBotItemListReadSeq()
  const stale2 = nextBotItemListReadSeq()
  const fresh = nextBotItemListReadSeq()
  const openRows: ListedBotItem[] = [
    { uid: 'reopenedCard', status: 'needs_you' },
    { uid: 'reopenedHeld', status: 'needs_you' }
  ]

  // Newer read shows both items open; two earlier misses arriving late must not retire them.
  retireClosedBotItemAskCardDrafts(hostKey, botId, openRows, askedAt, { needs_you: 2 }, fresh)
  retireClosedPhoneBotItemHeldAnswers(hostKey, botId, openRows, askedAt, { needs_you: 2 }, fresh)
  retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS, stale1)
  retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS, stale2)
  retireClosedPhoneBotItemHeldAnswers(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS, stale1)
  retireClosedPhoneBotItemHeldAnswers(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS, stale2)

  expect(readBotItemAskCardDraft(cardKey, 'e10')).toBeDefined()
  expect(sessionBotItemReplyTargets.read(cardTarget)).toBe(REPLY_TARGET)
  expect(readPhoneBotItemHeldAnswers(heldKey, 'e10')).not.toBe('')
  expect(sessionBotItemReplyTargets.read(heldTarget)).toBe(REPLY_TARGET)

  // Two fresh consecutive open-complete misses still retire both and clear reply targets.
  const next1 = nextBotItemListReadSeq()
  const next2 = nextBotItemListReadSeq()
  retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS, next1)
  retireClosedPhoneBotItemHeldAnswers(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS, next1)
  expect(readBotItemAskCardDraft(cardKey, 'e10')).toBeDefined()
  expect(readPhoneBotItemHeldAnswers(heldKey, 'e10')).not.toBe('')

  retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS, next2)
  retireClosedPhoneBotItemHeldAnswers(hostKey, botId, [], askedAt, ZERO_OPEN_COUNTS, next2)
  expect(readBotItemAskCardDraft(cardKey, 'e10')).toBeUndefined()
  expect(sessionBotItemReplyTargets.read(cardTarget)).toBe('')
  expect(readPhoneBotItemHeldAnswers(heldKey, 'e10')).toBe('')
  expect(sessionBotItemReplyTargets.read(heldTarget)).toBe('')
})
