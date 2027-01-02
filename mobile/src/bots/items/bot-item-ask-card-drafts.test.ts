import { createElement } from 'react'
import { act, create } from 'react-test-renderer'
import { afterEach, expect, it } from 'vitest'
import {
  botItemReplyTargetKey,
  sessionBotItemReplyTargets
} from '#shared/bots/items/bot-item-reply-target'
import { resetDurableDraftRowsForTests } from '../../drafts/durable-draft-rows'
import { ASK_OTHER_PICK } from '../../session/native-chat/input/prompts/use-mobile-native-chat-ask-answers'
import {
  botItemAskCardDraftsClock,
  botItemAskCardKey,
  readBotItemAskCardDraft,
  retireClosedBotItemAskCardDrafts,
  saveBotItemAskCardDraft,
  useSavedBotItemAskCard
} from './bot-item-ask-card-drafts'

const REPLY_TARGET = '{"bound":{"id":"e10:0","explicit":false},"wasEmpty":false,"hidden":null}'

afterEach(() => {
  resetDurableDraftRowsForTests()
})

function OnPageCard({ itemKey }: { itemKey: string }) {
  useSavedBotItemAskCard(itemKey)
  return null
}

it('retires absent drafts on complete reads while guarding askedAt, onPage, counts', async () => {
  const hostKey = 'host-1\nlocal'
  const botId = 'bot-1'
  const key = (uid: string) => botItemAskCardKey(hostKey, botId, uid)
  const target = (uid: string) => botItemReplyTargetKey(key(uid))

  saveBotItemAskCardDraft(key('gone'), 'e10', { '0': { picks: [0], other: '' } })
  sessionBotItemReplyTargets.write(target('gone'), REPLY_TARGET)
  saveBotItemAskCardDraft(key('openPage'), 'e10', { '0': { picks: [0], other: '' } })

  let renderer!: ReturnType<typeof create>
  try {
    await act(async () => {
      renderer = create(createElement(OnPageCard, { itemKey: key('openPage') }))
    })
    const askedAt = botItemAskCardDraftsClock()
    saveBotItemAskCardDraft(key('newer'), 'e10', { '0': { picks: [0], other: '' } })

    // Salvaged-count mismatch and filtered reads (omitted counts) keep absent drafts.
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, { needs_you: 1 })
    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt)
    expect(readBotItemAskCardDraft(key('gone'), 'e10')).toBeDefined()
    expect(sessionBotItemReplyTargets.read(target('gone'))).toBe(REPLY_TARGET)

    retireClosedBotItemAskCardDrafts(hostKey, botId, [], askedAt, {})
    expect(readBotItemAskCardDraft(key('gone'), 'e10')).toBeUndefined()
    expect(sessionBotItemReplyTargets.read(target('gone'))).toBe('')
    expect(readBotItemAskCardDraft(key('openPage'), 'e10')).toBeDefined()
    expect(readBotItemAskCardDraft(key('newer'), 'e10')).toBeDefined()
  } finally {
    await act(async () => renderer.unmount())
  }
})

it('retires replaced needs_you drafts only without unsent words and keeps working partials', () => {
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
  expect(sessionBotItemReplyTargets.read(target('pickOnly'))).toBe('')
  expect(readBotItemAskCardDraft(key('withWords'), 'e10')).toBeDefined()
  expect(sessionBotItemReplyTargets.read(target('withWords'))).toBe(REPLY_TARGET)
  expect(readBotItemAskCardDraft(key('working'), 'e10')).toBeDefined()
  expect(readBotItemAskCardDraft(key('prose'), 'e10')).toBeDefined()
})
