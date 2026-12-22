// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotRef } from '@/lib/bot-hosts'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { ActivityInboxRowHandlers } from './ActivityInboxRowControls'
import { ActivityInboxSnoozeHost, useActivityInboxSnooze } from './ActivityInboxSnoozeHost'
import type { ActivityInboxSelection } from './activity-inbox-selection'
import type * as BotItemBulkWrites from '@/components/bots/items/bot-item-bulk-writes'

const FIXED_NOW = new Date(2026, 11, 21, 14, 0, 0, 0).getTime()
const EXPECTED_B_UNTIL = new Date(2026, 11, 21, 15, 0, 0, 0).getTime()
const EXPECTED_A_UNTIL = new Date(2026, 11, 21, 18, 0, 0, 0).getTime()

type RecordedSnooze = {
  hostId: string
  botId: string
  uid: string
  othersLastEventId: string
  until: number | null
}

const recorded = new Map<string, RecordedSnooze>()

vi.mock('@/components/bots/items/bot-item-bulk-writes', async (importOriginal) => {
  const actual = await importOriginal<typeof BotItemBulkWrites>()
  return {
    ...actual,
    snoozeBotItems: (
      bot: BotRef,
      items: readonly Pick<BotItem, 'uid' | 'othersLastEventId'>[],
      until: number | null
    ) => {
      for (const item of items) {
        recorded.set(`${bot.hostId}\0${bot.id}\0${item.uid}`, {
          hostId: bot.hostId,
          botId: bot.id,
          uid: item.uid,
          othersLastEventId: item.othersLastEventId,
          until
        })
      }
      return Promise.resolve()
    }
  }
})

vi.mock('@/lib/window-activity/use-now', () => ({
  useNow: () => FIXED_NOW
}))

const NO_SELECTION: ActivityInboxSelection = {
  subscribe: () => () => {},
  keys: () => new Set(),
  toggle: () => {},
  set: () => {},
  clear: () => {},
  setPickable: () => {}
}

const BASE_HANDLERS: ActivityInboxRowHandlers = {
  selection: NO_SELECTION,
  toggleRead: () => {},
  clear: () => {}
}

beforeEach(() => {
  recorded.clear()
})

afterEach(() => {
  cleanup()
})

describe('ActivityInboxSnoozeHost routing invariant', () => {
  it('routes delayed direct dialog confirmation to captured hostA/botA/uid/event17 at 18:00 despite source mutation and interleaved hostB/botB with same uid', async () => {
    const botA: BotRef = { hostId: 'local', id: 'bot-a' }
    const botB: BotRef = { hostId: 'runtime:peer-b', id: 'bot-b' }
    const itemA = makeTestBotItem(42, {
      uid: 'uid-shared',
      status: 'needs_you',
      othersLastEventId: 'e17'
    })
    const itemB = makeTestBotItem(43, {
      uid: 'uid-shared',
      status: 'needs_you',
      othersLastEventId: 'e42'
    })

    const api: { current: ReturnType<typeof useActivityInboxSnooze> | null } = { current: null }
    function Harness(): React.JSX.Element {
      const snooze = useActivityInboxSnooze(BASE_HANDLERS)
      api.current = snooze
      return <ActivityInboxSnoozeHost commandsRef={snooze.commandsRef} />
    }

    render(<Harness />)

    // 1. Open Pick dialog for A (local/bot-a/uid-shared/e17)
    act(() => {
      api.current?.rowHandlers.pickItemSnooze?.({ bot: botA, item: itemA })
    })
    const dialog = await screen.findByRole('dialog')

    // 2. Mutate original source A to e999 and interleave immediate snooze for B (same uid on another host at 15:00)
    Object.assign(itemA, { othersLastEventId: 'e999' })
    act(() => {
      api.current?.rowHandlers.snoozeItem?.({ bot: botB, item: itemB }, EXPECTED_B_UNTIL)
    })
    await waitFor(() => expect(recorded.has('runtime:peer-b\0bot-b\0uid-shared')).toBe(true))
    expect(Object.fromEntries(recorded)).toEqual({
      'runtime:peer-b\0bot-b\0uid-shared': {
        hostId: 'runtime:peer-b',
        botId: 'bot-b',
        uid: 'uid-shared',
        othersLastEventId: 'e42',
        until: EXPECTED_B_UNTIL
      }
    })

    // 3. Confirm A's Later today preset directly -> must still route to local/bot-a/uid-shared/e17 at 18:00 with B unaffected
    const laterTodayButton = dialog.querySelector<HTMLButtonElement>('div button')
    if (!laterTodayButton) {
      throw new Error('Expected Later today preset button in Snooze dialog')
    }
    fireEvent.click(laterTodayButton)
    await waitFor(() => expect(recorded.has('local\0bot-a\0uid-shared')).toBe(true))
    expect(Object.fromEntries(recorded)).toEqual({
      'runtime:peer-b\0bot-b\0uid-shared': {
        hostId: 'runtime:peer-b',
        botId: 'bot-b',
        uid: 'uid-shared',
        othersLastEventId: 'e42',
        until: EXPECTED_B_UNTIL
      },
      'local\0bot-a\0uid-shared': {
        hostId: 'local',
        botId: 'bot-a',
        uid: 'uid-shared',
        othersLastEventId: 'e17',
        until: EXPECTED_A_UNTIL
      }
    })
  })
})
