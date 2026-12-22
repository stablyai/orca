// @vitest-environment happy-dom
import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotRef } from '@/lib/bot-hosts'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { ActivityInboxRowHandlers } from './ActivityInboxRowControls'
import { ActivityInboxSnoozeHost, useActivityInboxSnooze } from './ActivityInboxSnoozeHost'
import type { ActivityInboxSelection } from './activity-inbox-selection'
import type * as BotItemBulkWrites from '@/components/bots/items/bot-item-bulk-writes'

const FIXED_NOW = new Date(2026, 11, 21, 14, 0, 0, 0).getTime()
const snoozeBotItemsMock = vi.fn()
const hostDownMock = vi.fn((_hostId?: unknown) => false)

vi.mock('@/components/bots/items/bot-item-bulk-writes', async (importOriginal) => {
  const actual = await importOriginal<typeof BotItemBulkWrites>()
  return {
    ...actual,
    snoozeBotItems: (...args: unknown[]) => snoozeBotItemsMock(...args)
  }
})

vi.mock('@/lib/bot-host-views', () => ({
  isBotHostDown: (...args: unknown[]) => hostDownMock(...args)
}))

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
  snoozeBotItemsMock.mockReset().mockResolvedValue(undefined)
  hostDownMock.mockReset().mockReturnValue(false)
})

afterEach(() => {
  cleanup()
})

describe('ActivityInboxSnoozeHost routing invariants', () => {
  it('routes delayed direct dialog confirmation to captured hostA/botA/uid/event17 despite source mutation and interleaved hostB/botB with same uid', async () => {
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

    // 1. Open Pick dialog for A (hostA/botA/uid-shared/e17)
    act(() => {
      api.current?.rowHandlers.pickItemSnooze?.({ bot: botA, item: itemA })
    })
    const dialog = await screen.findByRole('dialog')

    // 2. Mutate original source A to e999 and interleave immediate snooze for B (same uid on another host)
    Object.assign(itemA, { othersLastEventId: 'e999' })
    const untilB = FIXED_NOW + 3_600_000
    act(() => {
      api.current?.rowHandlers.snoozeItem?.({ bot: botB, item: itemB }, untilB)
    })
    await waitFor(() => expect(snoozeBotItemsMock).toHaveBeenCalledTimes(1))
    expect(snoozeBotItemsMock).toHaveBeenNthCalledWith(
      1,
      { hostId: 'runtime:peer-b', id: 'bot-b' },
      [expect.objectContaining({ uid: 'uid-shared', othersLastEventId: 'e42' })],
      untilB
    )

    // 3. Confirm A's open dialog directly -> must still route to hostA/botA/uid-shared/e17
    const firstPreset = dialog.querySelector<HTMLButtonElement>('div button')
    if (!firstPreset) {
      throw new Error('Expected preset button in Snooze dialog')
    }
    fireEvent.click(firstPreset)
    await waitFor(() => expect(snoozeBotItemsMock).toHaveBeenCalledTimes(2))
    expect(snoozeBotItemsMock).toHaveBeenNthCalledWith(
      2,
      { hostId: 'local', id: 'bot-a' },
      [expect.objectContaining({ uid: 'uid-shared', othersLastEventId: 'e17' })],
      expect.any(Number)
    )
  })

  it('refuses closed items and down hosts before hook entry without throwing', () => {
    const botA: BotRef = { hostId: 'local', id: 'bot-a' }
    const closedItem = makeTestBotItem(5, { uid: 'uid-5', status: 'done' })
    const openItem = makeTestBotItem(6, { uid: 'uid-6', status: 'needs_you' })
    const api: { current: ReturnType<typeof useActivityInboxSnooze> | null } = { current: null }

    function Harness(): React.JSX.Element {
      const snooze = useActivityInboxSnooze(BASE_HANDLERS)
      api.current = snooze
      return <ActivityInboxSnoozeHost commandsRef={snooze.commandsRef} />
    }

    render(<Harness />)

    act(() => {
      api.current?.rowHandlers.snoozeItem?.({ bot: botA, item: closedItem }, FIXED_NOW + 60_000)
    })
    hostDownMock.mockReturnValue(true)
    act(() => {
      api.current?.rowHandlers.snoozeItem?.({ bot: botA, item: openItem }, FIXED_NOW + 60_000)
    })
    expect(snoozeBotItemsMock).not.toHaveBeenCalled()
  })
})
