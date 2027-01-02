// @vitest-environment happy-dom
import { cleanup, renderHook } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import type { Bot } from '#shared/bot-types'
import { isBotItemUnseen } from '#shared/bots/bot-item-groups'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItem } from '#shared/bots/items/bot-items'
import { listOwner, type BotItemsListMembers } from './bot-items-list-owner'
import { botItemSeenMark, useOpenedBotItemsSeen } from './use-bot-items-seen-mark'

afterEach(cleanup)

const testBot = { id: 'bot-1', hostId: 'local' } as Bot

describe('useOpenedBotItemsSeen and botItemSeenMark', () => {
  it('clears the unseen mark for a closed item after opening it and going back while keeping other unseen items marked', () => {
    const item32 = makeTestBotItem(32, {
      status: 'done',
      othersLastEventId: 'e32'
    })
    const item33 = makeTestBotItem(33, {
      status: 'done',
      othersLastEventId: 'e33'
    })

    const { result, rerender } = renderHook(
      ({ openItem }: { openItem: BotItem | undefined }) => useOpenedBotItemsSeen(openItem),
      { initialProps: { openItem: undefined as BotItem | undefined } }
    )

    // Before opening either item, both are unseen against seenAtOpen = 'e10'.
    const before = listOwner(testBot, 'e10', null, result.current)
    expect(isBotItemUnseen(item32, before.seenOf(item32))).toBe(true)
    expect(isBotItemUnseen(item33, before.seenOf(item33))).toBe(true)

    // Open #32, then return to the list.
    rerender({ openItem: item32 })
    rerender({ openItem: undefined })

    const afterBack = listOwner(testBot, 'e10', null, result.current)
    expect(isBotItemUnseen(item32, afterBack.seenOf(item32))).toBe(false)
    expect(isBotItemUnseen(item33, afterBack.seenOf(item33))).toBe(true)
  })

  it('shows the unseen mark again if an already-opened item receives newer activity', () => {
    const item32 = makeTestBotItem(32, {
      status: 'done',
      othersLastEventId: 'e32'
    })

    const { result, rerender } = renderHook(
      ({ openItem }: { openItem: BotItem | undefined }) => useOpenedBotItemsSeen(openItem),
      { initialProps: { openItem: item32 as BotItem | undefined } }
    )
    rerender({ openItem: undefined })

    const updatedItem32 = makeTestBotItem(32, {
      status: 'done',
      othersLastEventId: 'e35'
    })
    const owner = listOwner(testBot, 'e10', null, result.current)
    expect(isBotItemUnseen(updatedItem32, owner.seenOf(updatedItem32))).toBe(true)
  })

  it('clears opened items when walking between items and in group member lists', () => {
    const item32 = makeTestBotItem(32, { status: 'done', othersLastEventId: 'e32' })
    const item33 = makeTestBotItem(33, { status: 'done', othersLastEventId: 'e33' })

    const { result, rerender } = renderHook(
      ({ openItem }: { openItem: BotItem | undefined }) => useOpenedBotItemsSeen(openItem),
      { initialProps: { openItem: item32 as BotItem | undefined } }
    )
    rerender({ openItem: item33 })
    rerender({ openItem: undefined })

    const members: BotItemsListMembers = {
      foldKey: 'group:1',
      botOf: () => testBot,
      seenOf: () => 'e10',
      needBot: () => testBot,
      placeOf: () => null
    }
    const owner = listOwner(members, '', null, result.current)
    expect(isBotItemUnseen(item32, owner.seenOf(item32))).toBe(false)
    expect(isBotItemUnseen(item33, owner.seenOf(item33))).toBe(false)
    expect(botItemSeenMark('e50', item32, result.current)).toBe('e50')
  })
})
