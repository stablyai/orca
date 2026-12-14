// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { TooltipProvider } from '@/components/ui/tooltip'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotItem, BotItemStatus } from '../../../../../shared/bots/bot-items'
import type { botItemsNoticeParts } from '../../../../../shared/bots/bot-items-notice-parts'
import { NativeChatBotNeedsYouCards } from './NativeChatBotNeedsYouCard'

const BOT = { hostId: 'local', id: 'bot-1' }

const host = vi.hoisted(
  (): {
    status: BotItemStatus
    waitingAsk?: string
    reads: { uid: string; page: unknown }[]
    // While set, each read waits here until the test lets it land.
    held: (() => void)[] | null
    noticeParses: number
  } => ({ status: 'needs_you', waitingAsk: 'e4', reads: [], held: null, noticeParses: 0 })
)

vi.mock('@/components/bots/bot-workspace', () => ({
  useBotForChat: () => BOT,
  useBotGroupForWorkspace: () => null
}))
vi.mock('@/components/bots/items/bot-item-open', () => ({ openBotItem: vi.fn() }))
vi.mock('@/components/bots/items/use-bot-items', () => ({
  // An Items list read, which carries no waiting ask.
  botItemLastRead: (_bot: unknown, uid: string) => readItem({ uid, status: 'working' }),
  showBotItem: (_bot: unknown, uid: string, page: unknown) => {
    host.reads.push({ uid, page })
    const { status, waitingAsk } = host
    const lastEventId = `e${host.reads.length + 10}`
    const shown = { item: readItem({ uid, status, waitingAsk, lastEventId }), events: [] }
    const held = host.held
    return held ? new Promise((resolve) => held.push(() => resolve(shown))) : Promise.resolve(shown)
  }
}))

vi.mock('../../../../../shared/bots/bot-items-notice-parts', async (importOriginal) => {
  const actual = await importOriginal<{ botItemsNoticeParts: typeof botItemsNoticeParts }>()
  return {
    ...actual,
    botItemsNoticeParts: (...args: Parameters<typeof botItemsNoticeParts>) => {
      host.noticeParses += 1
      return actual.botItemsNoticeParts(...args)
    }
  }
})

function readItem(fields: Pick<BotItem, 'uid' | 'status'> & Partial<BotItem>): BotItem {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the card reads only the item's status, the ask it waits on and its newest event.
  return { question: null, ...fields } as BotItem
}

afterEach(() => {
  cleanup()
  vi.mocked(openBotItem).mockClear()
  window.getSelection()?.removeAllRanges()
  host.status = 'needs_you'
  host.waitingAsk = 'e4'
  host.reads = []
  host.held = null
  host.noticeParses = 0
})

// Reads are shared for the session, so each test asks about its own item.
let asked = 0
function newItemUid(): string {
  asked += 1
  return `item-${asked}`
}

function readsOf(uid: string): unknown[] {
  return host.reads.filter((read) => read.uid === uid).map((read) => read.page)
}

function itemsNotice(uids: string[]): void {
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['items'], itemUids: { 'bot-1': uids } }))
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

async function landHeldRead(): Promise<void> {
  host.held?.shift()?.()
  await settle()
}

async function doneRow() {
  const uid = newItemUid()
  host.status = 'done'
  host.waitingAsk = undefined
  const { container, getByText, getByRole } = render(
    <NativeChatBotNeedsYouCards items={[{ uid, question: 'Ship it?' }]} ownerBotId="bot-1" />,
    { wrapper: TooltipProvider }
  )
  await settle()
  const row = container.querySelector<HTMLElement>('[data-bot-needs-you]')!
  return { uid, row, title: getByText('Ship it?'), status: getByText('Done'), getByRole }
}

it('opens the same item across the row, except for text selection and separate controls', async () => {
  const { uid, row, title, status } = await doneRow()
  const arrow = row.lastElementChild!
  const selection = window.getSelection()!
  selection.selectAllChildren(title)
  expect(selection.toString()).toBe('Ship it?')
  fireEvent.click(title)
  selection.removeAllRanges()

  const menuItem = document.createElement('span')
  menuItem.setAttribute('role', 'menuitem')
  const controls = ['button', 'a', 'input'].map((tag) => document.createElement(tag))
  for (const control of [...controls, menuItem]) {
    row.append(control)
    fireEvent.click(control)
    fireEvent.keyDown(control, { key: 'Enter' })
  }
  expect(openBotItem).not.toHaveBeenCalled()

  for (const target of [status, title, row, arrow]) {
    fireEvent.click(target)
    expect(openBotItem).toHaveBeenCalledExactlyOnceWith(BOT, uid, 'bot-1')
    vi.mocked(openBotItem).mockClear()
  }
  expect(arrow.getAttribute('aria-hidden')).toBe('true')
})

it('gives the item one tab stop and opens it once per Enter or Space', async () => {
  const user = userEvent.setup({ delay: null })
  const { row, getByRole } = await doneRow()
  await user.tab()
  expect(document.activeElement).toBe(row)
  expect(getByRole('button')).toBe(row)
  await user.keyboard('{Enter}')
  expect(openBotItem).toHaveBeenCalledTimes(1)
  await user.keyboard(' ')
  expect(openBotItem).toHaveBeenCalledTimes(2)
  await user.tab()
  expect(document.activeElement).toBe(document.body)
})

it('drops Needs you and Open once an answer moves the item on, and only for that item', async () => {
  const uid = newItemUid()
  const { container, queryByText } = render(
    <NativeChatBotNeedsYouCards
      items={[{ uid, questionId: 'e4', question: 'Ship it?' }]}
      ownerBotId="bot-1"
    />,
    { wrapper: TooltipProvider }
  )
  await settle()
  expect(queryByText('Needs you')).not.toBeNull()
  expect(queryByText('Open')).not.toBeNull()

  host.status = 'working'
  host.waitingAsk = undefined
  itemsNotice(['another-item'])
  await settle()
  expect(readsOf(uid)).toHaveLength(1)
  expect(queryByText('Needs you')).not.toBeNull()

  itemsNotice([uid])
  await settle()
  expect(queryByText('Needs you')).toBeNull()
  expect(queryByText('Open')).toBeNull()
  expect(queryByText('In progress')).not.toBeNull()
  expect(container.textContent).toContain('Ship it?')
})

it('follows the ask, not the status: a partly answered ask still waits, an older one asked again does not', async () => {
  const uid = newItemUid()
  host.status = 'working'
  const first = { uid, questionId: 'e4', question: 'Ship it?' }
  const { container, queryByText, rerender } = render(
    <NativeChatBotNeedsYouCards items={[first]} ownerBotId="bot-1" />,
    { wrapper: TooltipProvider }
  )
  // The Items tab's list read names no waiting ask, so the row waits for the host's own read.
  expect(queryByText('In progress')).toBeNull()
  await settle()
  expect(queryByText('Needs you')).not.toBeNull()

  host.status = 'needs_you'
  host.waitingAsk = 'e9'
  rerender(
    <NativeChatBotNeedsYouCards
      items={[first, { uid, questionId: 'e9', question: 'And docs?' }]}
      ownerBotId="bot-1"
    />
  )
  itemsNotice([uid])
  await settle()
  const [older, newer] = container.querySelectorAll('[data-bot-needs-you]')
  // The older ask's row: the item's status and the open icon; only the newer ask's keeps Open.
  expect(older?.textContent).not.toContain('Open')
  expect(newer?.textContent).toContain('Open')
})

it('decides by the status for a row whose note names no ask', async () => {
  const uid = newItemUid()
  host.waitingAsk = undefined
  const { queryByText } = render(
    <NativeChatBotNeedsYouCards items={[{ uid, question: 'Ship it?' }]} ownerBotId="bot-1" />,
    { wrapper: TooltipProvider }
  )
  await settle()
  expect(queryByText('Needs you')).not.toBeNull()

  host.status = 'working'
  itemsNotice([uid])
  await settle()
  expect(queryByText('Needs you')).toBeNull()
  expect(queryByText('In progress')).not.toBeNull()
})

it('lands the newest read last: a notice during a read waits for it, then reads what came after', async () => {
  const uid = newItemUid()
  host.held = []
  const { queryByText } = render(
    <NativeChatBotNeedsYouCards
      items={[{ uid, questionId: 'e4', question: 'Ship it?' }]}
      ownerBotId="bot-1"
    />,
    { wrapper: TooltipProvider }
  )
  await settle()
  host.status = 'working'
  host.waitingAsk = undefined
  itemsNotice([uid])
  itemsNotice([uid])
  expect(readsOf(uid)).toHaveLength(1)

  // The read from before the answer lands first, then the one notice read after it.
  await landHeldRead()
  expect(queryByText('Needs you')).not.toBeNull()
  expect(readsOf(uid)).toEqual([{ newest: true }, { after: 'e11' }])
  await landHeldRead()
  expect(queryByText('Needs you')).toBeNull()
  expect(queryByText('In progress')).not.toBeNull()
  expect(readsOf(uid)).toHaveLength(2)
})

it('paints an answered ask from the last read when its row mounts again', async () => {
  const uid = newItemUid()
  const items = [{ uid, questionId: 'e4', question: 'Ship it?' }]
  host.status = 'working'
  host.waitingAsk = undefined
  const shown = render(<NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />, {
    wrapper: TooltipProvider
  })
  await settle()
  expect(shown.queryByText('In progress')).not.toBeNull()
  shown.unmount()

  host.held = []
  const { queryByText } = render(<NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />, {
    wrapper: TooltipProvider
  })
  expect(queryByText('Needs you')).toBeNull()
  expect(queryByText('In progress')).not.toBeNull()
  // It still reads again, for any change while no row showed it, and only what came after.
  expect(readsOf(uid)).toEqual([{ newest: true }, { after: 'e11' }])
})

it('reads an item once for every row that shows it', async () => {
  const uid = newItemUid()
  const items = [{ uid, questionId: 'e4', question: 'Ship it?' }]
  render(
    <>
      <NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />
      <NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />
    </>,
    { wrapper: TooltipProvider }
  )
  await settle()
  expect(readsOf(uid)).toHaveLength(1)

  itemsNotice([uid])
  await settle()
  expect(readsOf(uid)).toHaveLength(2)
})

it('reads only the named item when many items of one bot are shown, parsing the notice once', async () => {
  const items = Array.from({ length: 200 }, () => ({
    uid: newItemUid(),
    questionId: 'e4',
    question: 'Ship it?'
  }))
  render(<NativeChatBotNeedsYouCards items={items} ownerBotId="bot-1" />, {
    wrapper: TooltipProvider
  })
  await settle()
  expect(host.reads).toHaveLength(200)
  host.reads = []

  const uid = items[100]?.uid ?? ''
  itemsNotice([uid])
  await settle()
  expect(host.noticeParses).toBe(1)
  expect(host.reads.map((read) => read.uid)).toEqual([uid])
})
