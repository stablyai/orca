import { createElement, useEffect } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it, vi } from 'vitest'

vi.mock('react-native', () => ({
  Platform: { OS: 'ios' },
  AppState: { currentState: 'active', addEventListener: () => ({ remove: () => {} }) }
}))

import type { BotItemQuestionShape } from '#shared/bots/items/bot-item-ask'
import {
  botItemHeldAnswer,
  type BotItemHeldAnswers
} from '#shared/bots/items/bot-item-held-answers'
import {
  botItemReplyTargetKey,
  sessionBotItemReplyTargets
} from '#shared/bots/items/bot-item-reply-target'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemHeldAnswersScope } from '#shared/bots/items/use-bot-item-question-steps'
import { resetDurableDraftRowsForTests } from '../../drafts/durable-draft-rows'
import { ASK_OTHER_PICK } from '../../session/native-chat/input/prompts/use-mobile-native-chat-ask-answers'
import {
  botItemAskCardDraftsClock,
  botItemAskCardKey,
  captureBotItemAnswer,
  markBotItemAskCardSent,
  readBotItemAskCardDraft,
  retireBotItemAskCardDraft,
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
const PICK_ONLY = { '0': { picks: [0], other: '' } }
const OTHER_WORDS = { '0': { picks: [ASK_OTHER_PICK], other: 'Wait for QA' } }
const LEGACY_DECISIONS: BotItemQuestionShape['decisions'] = [
  { question: 'Env?', replies: [{ label: 'Prod', recommended: false }] },
  { question: 'Tag?', replies: [{ label: 'v1', recommended: false }] }
]
const LEGACY_SHAPE: BotItemQuestionShape = { body: '', decisions: LEGACY_DECISIONS }

afterEach(() => {
  resetDurableDraftRowsForTests()
})

function botScope(n: number) {
  const hostKey = `host-${n}\nlocal`
  const botId = `bot-${n}`
  const key = (uid: string) => botItemAskCardKey(hostKey, botId, uid)
  const target = (uid: string) => botItemReplyTargetKey(key(uid))
  return { hostKey, botId, key, target }
}

function OnPageCard({ itemKey }: { itemKey: string }) {
  useSavedBotItemAskCard(itemKey)
  return null
}

function HeldHarness({
  scopeKey,
  holdRef
}: {
  scopeKey: string
  holdRef: { current: ((answers: BotItemHeldAnswers) => void) | null }
}) {
  const { hold } = useBotItemHeldAnswers(scopeKey, LEGACY_SHAPE)
  useEffect(() => {
    holdRef.current = hold
  }, [hold, holdRef])
  return null
}

async function holdOffPageAnswers(itemKey: string, askId: string): Promise<void> {
  const holdRef: { current: ((answers: BotItemHeldAnswers) => void) | null } = { current: null }
  const mounted: { current: ReturnType<typeof create> | null } = { current: null }
  try {
    await act(async () => {
      mounted.current = create(
        createElement(HeldHarness, { scopeKey: botItemHeldAnswersScope(itemKey, askId), holdRef })
      )
    })
    expect(holdRef.current).not.toBeNull()
    await act(async () => {
      holdRef.current?.([botItemHeldAnswer('Custom'), null])
    })
  } finally {
    await act(async () => {
      mounted.current?.unmount()
    })
  }
}

it('preserves unsent words on explicit close, retires word-free/sent drafts, and honors guards', async () => {
  const { hostKey, botId, key, target } = botScope(1)
  saveBotItemAskCardDraft(key('freeText'), 'e10', { '0': { picks: [], other: 'Need staging' } })
  saveBotItemAskCardDraft(key('otherWords'), 'e10', OTHER_WORDS)
  saveBotItemAskCardDraft(key('pickOnly'), 'e10', PICK_ONLY)
  saveBotItemAskCardDraft(key('sentDraft'), 'e10', OTHER_WORDS)
  markBotItemAskCardSent(key('sentDraft'), 'e10')
  saveBotItemAskCardDraft(key('openPage'), 'e10', PICK_ONLY)
  const recording = captureBotItemAnswer(key('recording'), 'e10', '0', null, Symbol())
  const closedGuarded = ['freeText', 'otherWords', 'pickOnly', 'sentDraft']
  const untouched = ['noCard', 'openPage', 'recording', 'newer']
  for (const uid of [...closedGuarded, ...untouched]) {
    sessionBotItemReplyTargets.write(target(uid), REPLY_TARGET)
  }

  let renderer!: ReturnType<typeof create>
  try {
    await act(async () => {
      renderer = create(createElement(OnPageCard, { itemKey: key('openPage') }))
    })
    const askedAt = botItemAskCardDraftsClock()
    saveBotItemAskCardDraft(key('newer'), 'e10', PICK_ONLY)

    const closed: ListedBotItem[] = [
      { uid: 'freeText', status: 'done' },
      { uid: 'otherWords', status: 'canceled' },
      { uid: 'pickOnly', status: 'done' },
      { uid: 'sentDraft', status: 'canceled' },
      { uid: 'noCard', status: 'done' },
      { uid: 'openPage', status: 'done' },
      { uid: 'recording', status: 'done' },
      { uid: 'newer', status: 'canceled' }
    ]
    retireClosedBotItemAskCardDrafts(hostKey, botId, closed, askedAt)

    expect(readBotItemAskCardDraft(key('freeText'), 'e10')).toBeDefined()
    expect(readBotItemAskCardDraft(key('otherWords'), 'e10')).toBeDefined()
    expect(readBotItemAskCardDraft(key('pickOnly'), 'e10')).toBeUndefined()
    expect(readBotItemAskCardDraft(key('sentDraft'), 'e10')).toBeUndefined()
    for (const uid of closedGuarded) {
      expect(sessionBotItemReplyTargets.read(target(uid))).toBe('')
    }
    for (const uid of untouched) {
      expect(sessionBotItemReplyTargets.read(target(uid))).toBe(REPLY_TARGET)
    }
    expect(readBotItemAskCardDraft(key('openPage'), 'e10')).toBeDefined()
    expect(readBotItemAskCardDraft(key('recording'), 'e10')).toEqual({})
    expect(readBotItemAskCardDraft(key('newer'), 'e10')).toBeDefined()

    const doneItem = makeTestBotItem(1, { uid: 'freeText', status: 'done' })
    const canceledItem = makeTestBotItem(2, { uid: 'otherWords', status: 'canceled' })
    expect(retireBotItemAskCardDraft(key('freeText'), doneItem, [], null)).toEqual({
      words: 'Need staging',
      replaced: false
    })
    expect(retireBotItemAskCardDraft(key('otherWords'), canceledItem, [], null)).toEqual({
      words: 'Wait for QA',
      replaced: false
    })
    expect(readBotItemAskCardDraft(key('freeText'), 'e10')).toBeUndefined()
    expect(readBotItemAskCardDraft(key('otherWords'), 'e10')).toBeUndefined()
  } finally {
    recording.release?.()
    await act(async () => {
      renderer.unmount()
    })
  }
})

it('keeps drafts and reply targets across repeated omitting list reads', () => {
  const { hostKey, botId, key, target } = botScope(2)
  saveBotItemAskCardDraft(key('olderClosed'), 'e10', OTHER_WORDS)
  saveBotItemAskCardDraft(key('reassigned'), 'e10', PICK_ONLY)
  sessionBotItemReplyTargets.write(target('olderClosed'), REPLY_TARGET)
  sessionBotItemReplyTargets.write(target('reassigned'), REPLY_TARGET)

  const askedAt = botItemAskCardDraftsClock()
  for (let read = 0; read < 3; read += 1) {
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt)
  }

  expect(readBotItemAskCardDraft(key('olderClosed'), 'e10')).toBeDefined()
  expect(readBotItemAskCardDraft(key('reassigned'), 'e10')).toBeDefined()
  expect(sessionBotItemReplyTargets.read(target('olderClosed'))).toBe(REPLY_TARGET)
  expect(sessionBotItemReplyTargets.read(target('reassigned'))).toBe(REPLY_TARGET)
})

it('retires replaced needs_you drafts only without words and preserves reply targets', () => {
  const { hostKey, botId, key, target } = botScope(3)
  const decisions = [{ question: 'Ship?', replies: [{ label: 'Yes', recommended: false }] }]
  saveBotItemAskCardDraft(key('pickOnly'), 'e10', PICK_ONLY)
  saveBotItemAskCardDraft(key('withWords'), 'e10', OTHER_WORDS)
  saveBotItemAskCardDraft(key('working'), 'e10', { '1': { picks: [0], other: '' } })
  saveBotItemAskCardDraft(key('prose'), 'e10', PICK_ONLY)
  sessionBotItemReplyTargets.write(target('pickOnly'), REPLY_TARGET)
  sessionBotItemReplyTargets.write(target('withWords'), REPLY_TARGET)

  retireClosedBotItemAskCardDrafts(
    hostKey,
    botId,
    [
      { uid: 'pickOnly', status: 'needs_you', question: { eventId: 'e12', text: 'Q', decisions } },
      { uid: 'withWords', status: 'needs_you', question: { eventId: 'e12', text: 'Q', decisions } },
      { uid: 'working', status: 'working', question: null },
      { uid: 'prose', status: 'needs_you', question: { eventId: 'e12', text: 'Status?' } }
    ],
    botItemAskCardDraftsClock()
  )

  expect(readBotItemAskCardDraft(key('pickOnly'), 'e10')).toBeUndefined()
  expect(sessionBotItemReplyTargets.read(target('pickOnly'))).toBe(REPLY_TARGET)
  expect(readBotItemAskCardDraft(key('withWords'), 'e10')).toBeDefined()
  expect(sessionBotItemReplyTargets.read(target('withWords'))).toBe(REPLY_TARGET)
  expect(readBotItemAskCardDraft(key('working'), 'e10')).toBeDefined()
  expect(readBotItemAskCardDraft(key('prose'), 'e10')).toBeDefined()
})

it('retires loaded off-page held answers only on explicit close, not omission or replace', async () => {
  const { hostKey, botId, key, target } = botScope(4)
  await holdOffPageAnswers(key('legacyDone'), 'e10')
  await holdOffPageAnswers(key('legacyCanceled'), 'e10')
  sessionBotItemReplyTargets.write(target('legacyDone'), REPLY_TARGET)
  sessionBotItemReplyTargets.write(target('legacyCanceled'), REPLY_TARGET)

  const askedAt = botItemAskCardDraftsClock()
  for (let read = 0; read < 3; read += 1) {
    retireClosedPhoneBotItemHeldAnswers(hostKey, botId, [], askedAt)
  }
  const nextAsk = { eventId: 'e12', text: 'Q', decisions: LEGACY_DECISIONS }
  retireClosedPhoneBotItemHeldAnswers(
    hostKey,
    botId,
    [{ uid: 'legacyDone', status: 'needs_you', question: nextAsk }],
    askedAt
  )
  expect(readPhoneBotItemHeldAnswers(key('legacyDone'), 'e10')).not.toBe('')
  expect(readPhoneBotItemHeldAnswers(key('legacyCanceled'), 'e10')).not.toBe('')
  expect(sessionBotItemReplyTargets.read(target('legacyDone'))).toBe(REPLY_TARGET)
  expect(sessionBotItemReplyTargets.read(target('legacyCanceled'))).toBe(REPLY_TARGET)

  retireClosedPhoneBotItemHeldAnswers(
    hostKey,
    botId,
    [
      { uid: 'legacyDone', status: 'done' },
      { uid: 'legacyCanceled', status: 'canceled' }
    ],
    askedAt
  )
  expect(readPhoneBotItemHeldAnswers(key('legacyDone'), 'e10')).toBe('')
  expect(readPhoneBotItemHeldAnswers(key('legacyCanceled'), 'e10')).toBe('')
  expect(sessionBotItemReplyTargets.read(target('legacyDone'))).toBe('')
  expect(sessionBotItemReplyTargets.read(target('legacyCanceled'))).toBe('')
})
