// @vitest-environment happy-dom
import React, { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fixtureCos } from '../../../component-fixtures/fixture-bot-panel'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { Bot } from '../../../../../shared/bot-types'
import { ActivityInboxRow } from './ActivityInboxRow'
import {
  ActivityInboxRowHandlersContext,
  useActivityInboxRowControls,
  type ActivityInboxRowHandlers
} from './ActivityInboxRowControls'
import { ActivityInboxSnoozeHost, useActivityInboxSnooze } from './ActivityInboxSnoozeHost'
import { useActivityInboxKeyboard } from './use-activity-inbox-keyboard'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type * as BotItemBulkWrites from '@/components/bots/items/bot-item-bulk-writes'
import type { ActivityInboxSelection } from './activity-inbox-selection'

const snoozeBotItemsMock = vi.fn()
const toastErrorMock = vi.fn()

vi.mock('@/components/bots/items/bot-item-bulk-writes', async (importOriginal) => {
  const actual = await importOriginal<typeof BotItemBulkWrites>()
  return {
    ...actual,
    snoozeBotItems: (...args: unknown[]) => snoozeBotItemsMock(...args)
  }
})

vi.mock('sonner', () => ({
  toast: { error: (...args: unknown[]) => toastErrorMock(...args) }
}))

const FIXED_NOW = new Date(2026, 11, 21, 14, 0, 0, 0).getTime()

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

function makeBot(id: string): Bot {
  return {
    ...fixtureCos,
    id,
    name: `Bot ${id}`,
    folderWorkspaceId: `ws-${id}`
  }
}

function RowUnderTest({
  entry,
  onOpen
}: {
  entry: ActivityInboxEntry
  onOpen: () => void
}): React.JSX.Element {
  const controls = useActivityInboxRowControls(entry)
  return (
    <ActivityInboxRow
      rowKey={entry.key}
      {...controls}
      avatar={<span />}
      title={entry.kind === 'item' ? entry.bot.name : 'Agent'}
      timestamp={entry.at}
      line={entry.kind === 'item' ? entry.item.title : 'Line'}
      contextIcon={<span />}
      context="#1 · Needs you"
      selected={false}
      onOpen={onOpen}
    />
  )
}

beforeEach(() => {
  snoozeBotItemsMock.mockReset().mockResolvedValue(undefined)
  toastErrorMock.mockReset()
})

afterEach(() => {
  cleanup()
})

describe('ActivityInboxSnoozeHost & row controls', () => {
  it('isolates dialog draft edits from parent renders and preserves exact snapshot across empty list + mutation', async () => {
    const botA = makeBot('bot-a')
    const itemA = makeTestBotItem(42, {
      uid: 'uid-42',
      title: 'Confirm release window',
      status: 'needs_you',
      othersLastEventId: 'e17'
    })
    const entryA: ActivityInboxEntry = {
      kind: 'item',
      key: 'item:host-alpha:bot-a:uid-42',
      at: 1_700_000_000_000,
      bot: botA,
      item: itemA,
      read: false
    }

    let parentRenders = 0
    const seenContextValues: unknown[] = []
    const onOpen = vi.fn()
    const baseHandlers: ActivityInboxRowHandlers = {
      selection: NO_SELECTION,
      toggleRead: vi.fn(),
      clear: vi.fn()
    }

    function Harness(): React.JSX.Element {
      parentRenders += 1
      const [rows, setRows] = useState<ActivityInboxEntry[]>([entryA])
      const snooze = useActivityInboxSnooze(baseHandlers)
      seenContextValues.push(snooze.rowHandlers)
      return (
        <TooltipProvider>
          <button type="button" data-testid="clear-list" onClick={() => setRows([])}>
            Empty
          </button>
          <ActivityInboxSnoozeHost commandsRef={snooze.commandsRef} />
          {rows.length > 0 ? (
            <ActivityInboxRowHandlersContext.Provider value={snooze.rowHandlers}>
              <div role="list">
                {rows.map((entry) => (
                  <RowUnderTest key={entry.key} entry={entry} onOpen={onOpen} />
                ))}
              </div>
            </ActivityInboxRowHandlersContext.Provider>
          ) : null}
        </TooltipProvider>
      )
    }

    render(<Harness />)
    expect(parentRenders).toBe(1)

    // Verify middle Clock order: Mark as read -> Snooze -> Clear
    const actionButtons = Array.from(
      document.querySelectorAll<HTMLButtonElement>('[data-activity-inbox-actions] button')
    ).map((b) => b.getAttribute('aria-label'))
    expect(actionButtons).toEqual(['Mark as read', 'Snooze', 'Clear'])

    // Open Snooze menu without triggering row onOpen
    const snoozeTrigger = screen.getByRole('button', { name: 'Snooze' })
    fireEvent.pointerDown(snoozeTrigger, { button: 0, ctrlKey: false })
    fireEvent.click(snoozeTrigger)
    const pickItem = await screen.findByRole('menuitem', { name: 'Pick a time…' })
    expect(onOpen).not.toHaveBeenCalled()

    // Open dialog
    fireEvent.click(pickItem)
    await screen.findByRole('dialog')
    const rendersBeforeEdit = parentRenders

    // Switch to Custom time inside dialog -> must NOT re-render parent Harness
    fireEvent.click(screen.getByRole('button', { name: 'Custom time' }))
    await screen.findByRole('button', { name: 'Back' })
    expect(parentRenders).toBe(rendersBeforeEdit)
    expect(seenContextValues.every((v) => Object.is(v, seenContextValues[0]))).toBe(true)

    // Remove all rows AND mutate the original item reference before confirming
    fireEvent.click(screen.getByTestId('clear-list'))
    Object.assign(itemA, { othersLastEventId: 'e999' })

    // Confirm custom snooze while list is empty
    fireEvent.click(screen.getByRole('button', { name: 'Snooze' }))
    await waitFor(() => expect(snoozeBotItemsMock).toHaveBeenCalledTimes(1))
    expect(snoozeBotItemsMock).toHaveBeenCalledWith(
      { hostId: 'local', id: 'bot-a' },
      [expect.objectContaining({ uid: 'uid-42', othersLastEventId: 'e17' })],
      expect.any(Number)
    )
  })

  it('rejects inadmissible targets without throwing and recovers cleanly after RPC rejection', async () => {
    const bot = makeBot('bot-b')
    const closedItem = makeTestBotItem(5, { uid: 'uid-5', status: 'done' })
    const openItem = makeTestBotItem(6, { uid: 'uid-6', status: 'needs_you' })
    const ref: { current: ReturnType<typeof useActivityInboxSnooze> | null } = { current: null }
    const baseHandlers: ActivityInboxRowHandlers = {
      selection: NO_SELECTION,
      toggleRead: vi.fn(),
      clear: vi.fn()
    }

    function Harness(): React.JSX.Element {
      const snooze = useActivityInboxSnooze(baseHandlers)
      ref.current = snooze
      return <ActivityInboxSnoozeHost commandsRef={snooze.commandsRef} />
    }

    render(<Harness />)

    // Inadmissible closed item is ignored synchronously without calling RPC
    act(() => {
      ref.current?.rowHandlers.snoozeItem?.({ bot, item: closedItem }, FIXED_NOW + 60_000)
    })
    expect(snoozeBotItemsMock).not.toHaveBeenCalled()

    // Failed RPC surfaces error toast without uncaught rejection, and retry succeeds
    snoozeBotItemsMock.mockRejectedValueOnce(new Error('host unreachable'))
    act(() => {
      ref.current?.rowHandlers.snoozeItem?.({ bot, item: openItem }, FIXED_NOW + 60_000)
    })
    await waitFor(() => expect(toastErrorMock).toHaveBeenCalledTimes(1))

    snoozeBotItemsMock.mockResolvedValueOnce(undefined)
    act(() => {
      ref.current?.rowHandlers.snoozeItem?.({ bot, item: openItem }, FIXED_NOW + 120_000)
    })
    await waitFor(() => expect(snoozeBotItemsMock).toHaveBeenCalledTimes(2))
  })

  it('advances keyboard focus to next surviving row or scroller when focused row commits out', () => {
    function KeyboardHarness(): React.JSX.Element {
      const [keys, setKeys] = useState(['r1', 'r2'])
      const listRef = useRef<HTMLDivElement | null>(null)
      const scrollRef = useRef<HTMLDivElement | null>(null)
      const keyboard = useActivityInboxKeyboard({
        listRef,
        fallbackFocusRef: scrollRef,
        orderedKeys: keys,
        onToggleRead: () => false,
        onClear: () => false,
        onPick: () => {},
        onDropPicks: () => false,
        onMarkAllRead: () => {}
      })
      return (
        <div>
          <button type="button" data-testid="drop-first" onClick={() => setKeys((k) => k.slice(1))}>
            Drop first
          </button>
          <div ref={scrollRef} tabIndex={-1} data-testid="scroller">
            <div ref={listRef} onKeyDown={keyboard.onKeyDown} onFocus={keyboard.onFocus}>
              {keys.map((k) => (
                <div key={k} data-activity-inbox-key={k}>
                  <button type="button" data-activity-inbox-row-button="" data-testid={`btn-${k}`}>
                    {k}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )
    }

    render(<KeyboardHarness />)
    const btn1 = screen.getByTestId('btn-r1')
    btn1.focus()
    fireEvent.focus(btn1)
    // Simulate keyboard navigation activating focusedKey tracking then dropping r1
    fireEvent.keyDown(btn1, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(screen.getByTestId('btn-r2'))
    fireEvent.keyDown(screen.getByTestId('btn-r2'), { key: 'ArrowUp' })
    expect(document.activeElement).toBe(btn1)

    // Remove r1 while focus is dropped to body (unmounted row)
    act(() => {
      btn1.blur()
    })
    fireEvent.click(screen.getByTestId('drop-first'))
    expect(document.activeElement).toBe(screen.getByTestId('btn-r2'))

    // Remove last remaining row r2 -> focus lands on scroller
    act(() => {
      screen.getByTestId('btn-r2').blur()
    })
    fireEvent.click(screen.getByTestId('drop-first'))
    expect(document.activeElement).toBe(screen.getByTestId('scroller'))
  })
})
