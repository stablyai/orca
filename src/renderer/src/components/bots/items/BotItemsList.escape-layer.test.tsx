// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useMemo, useRef } from 'react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import { groupBotItems } from '../../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'

vi.mock('./use-bot-items', () => ({ setBotItemsStatus: vi.fn() }))

import { BotItemsList } from './BotItemsList'

const BOT: Bot = {
  id: 'bot-a',
  name: 'Bot builder',
  hostId: 'local',
  folder: 'bot-builder',
  folderWorkspaceId: 'w1',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}
const NOW = Date.parse('2026-11-20T12:00:00Z')
const ITEMS = [1, 2, 3].map((number) =>
  makeTestBotItem(number, { status: 'planned', lastActivityAt: NOW - number * 1000 })
)

function Panel(): React.JSX.Element {
  const scroller = useRef<HTMLDivElement | null>(null)
  const groups = useMemo(() => groupBotItems(ITEMS, null, NOW, 'e10'), [])
  return (
    <div ref={scroller} data-bot-items-scroller="">
      <BotItemsList
        allClear={null}
        bot={BOT}
        groups={groups}
        seenEventId="e10"
        closedTotal={0}
        onMoreClosed={null}
        staleDays={null}
        now={NOW}
        onOpen={() => {}}
        scroller={scroller}
      />
    </div>
  )
}

const pressEscape = (target: Element) =>
  fireEvent.keyDown(target, { key: 'Escape', bubbles: true, cancelable: true })

async function selectTwo(): Promise<void> {
  render(<Panel />, { wrapper: TooltipProvider })
  fireEvent.click(screen.getByRole('button', { name: /^Planned/ }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Item 1' }))
  fireEvent.click(screen.getByRole('checkbox', { name: 'Select Item 2' }))
  expect(screen.getByText('2 selected')).toBeTruthy()
}

async function openMoveTo(): Promise<void> {
  await act(async () => {
    fireEvent.keyDown(screen.getByRole('button', { name: 'Move to' }), { key: 'Enter' })
  })
}

afterEach(() => {
  cleanup()
  localStorage.clear()
})

it('closes the Move to menu on Escape and keeps the selection', async () => {
  await selectTwo()
  await openMoveTo()
  const item = await screen.findByRole('menuitem', { name: 'Waiting…' })

  await act(async () => pressEscape(item))
  expect(screen.queryByRole('menu')).toBeNull()
  expect(screen.getByText('2 selected')).toBeTruthy()
})

it('closes the Waiting dialog on Escape and keeps the selection', async () => {
  await selectTwo()
  await openMoveTo()
  await act(async () => {
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Waiting…' }))
  })
  const input = await screen.findByPlaceholderText('Waiting on')

  await act(async () => pressEscape(input))
  expect(screen.queryByRole('dialog')).toBeNull()
  expect(screen.getByText('2 selected')).toBeTruthy()
})

it('clears the selection on Escape when no menu or dialog is open', async () => {
  await selectTwo()

  await act(async () => pressEscape(screen.getByRole('checkbox', { name: 'Select Item 1' })))
  expect(screen.queryByText('2 selected')).toBeNull()
})
