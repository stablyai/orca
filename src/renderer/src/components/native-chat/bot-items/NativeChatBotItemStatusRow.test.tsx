// @vitest-environment happy-dom
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { emitBotsChangedWindowEvent } from '@/lib/bots-changed-window-event'
import type { BotItem, BotItemStatus } from '../../../../../shared/bots/bot-items'
import { NativeChatBotItemStatusRow } from './NativeChatBotItemStatusRow'

const BOT = { hostId: 'local' as const, id: 'bot-1' }

const host = vi.hoisted((): { status: BotItemStatus; fail: boolean; reads: number } => ({
  status: 'waiting',
  fail: false,
  reads: 0
}))

vi.mock('@/components/bots/bot-workspace', () => ({
  useBotForChat: () => BOT,
  useBotGroupForWorkspace: () => null
}))
vi.mock('@/components/bots/items/bot-item-open', () => ({ openBotItemInHome: vi.fn() }))
vi.mock('@/components/bots/items/use-bot-items', () => ({
  botItemLastRead: () => null,
  showBotItem: (_bot: unknown, uid: string) => {
    host.reads += 1
    if (host.fail) {
      return Promise.reject(new Error('offline'))
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the row reads only the item's status and newest event.
    const item = { uid, status: host.status, lastEventId: `e${host.reads + 10}` } as BotItem
    return Promise.resolve({ item, events: [] })
  }
}))

afterEach(() => {
  cleanup()
  host.status = 'waiting'
  host.fail = false
  host.reads = 0
})

// Live reads are shared for the session, so each test asks about its own item.
let shown = 0
function newItemUid(): string {
  shown += 1
  return `status-item-${shown}`
}

function itemsNotice(uid: string): void {
  act(() => emitBotsChangedWindowEvent('local', { kinds: ['items'], itemUids: { 'bot-1': [uid] } }))
}

async function settle(): Promise<void> {
  await act(async () => {
    await Promise.resolve()
    await Promise.resolve()
  })
}

function renderRow(uid: string) {
  return render(
    <NativeChatBotItemStatusRow
      note={{
        noteId: `n-${uid}`,
        by: 'bot',
        entries: [
          {
            uid,
            number: 1,
            title: 'Review project guidelines',
            status: 'waiting',
            event: 'status',
            from: 'working',
            to: 'waiting'
          }
        ]
      }}
    />,
    { wrapper: TooltipProvider }
  )
}

it('keeps the recorded Waiting beside Now once a live read moves the item on, refreshed by notices', async () => {
  const uid = newItemUid()
  const { container } = renderRow(uid)
  await settle()
  const row = container.querySelector<HTMLButtonElement>('[data-bot-item-status-row]')
  // Still standing where the row recorded it: no second status.
  expect(row?.textContent).toContain('Waiting')
  expect(row?.textContent).not.toContain('Now:')
  expect(row?.getAttribute('aria-label')).toBe('Review project guidelines, Waiting')

  host.status = 'done'
  itemsNotice(uid)
  await settle()
  expect(row?.textContent).toContain('Waiting')
  expect(row?.textContent).toContain('Now: Done')
  expect(row?.getAttribute('aria-label')).toBe('Review project guidelines, then Waiting; now Done')

  // Reopened elsewhere: the same mounted row follows without remounting.
  host.status = 'working'
  itemsNotice(uid)
  await settle()
  expect(row?.textContent).toContain('Waiting')
  expect(row?.textContent).toContain('Now: In progress')
  expect(row?.getAttribute('aria-label')).toBe(
    'Review project guidelines, then Waiting; now In progress'
  )
})

it('shows only the recorded status when the live read fails', async () => {
  const uid = newItemUid()
  host.fail = true
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    const { container } = renderRow(uid)
    await settle()
    const row = container.querySelector<HTMLButtonElement>('[data-bot-item-status-row]')
    expect(row?.textContent).toContain('Review project guidelines')
    expect(row?.textContent).toContain('Waiting')
    expect(row?.textContent).not.toContain('Now:')
  } finally {
    warn.mockRestore()
  }
})
