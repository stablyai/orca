// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

const attention = vi.hoisted(() => ({
  count: 0,
  running: { sessions: 0, runningBots: 0, doneUnread: 0 }
}))
const needsYou = vi.hoisted(() => ({ count: 0 }))
const waitingReview = vi.hoisted(() => ({
  bots: [{ id: 'bot-a' }],
  permissions: new Set<string>(),
  rooms: []
}))

vi.mock('./folders/bot-folder-attention', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useFolderAttention: () => ({ count: needsYou.count, waiting: () => waitingReview }),
  useFolderRunning: () => attention.running
}))

import { ConfirmationDialogProvider } from '@/components/dismiss/confirmation/confirmation-dialog'
import { TooltipProvider } from '@/components/ui/tooltip'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import { makeTestBot } from '../../../../shared/bots/core/bot.test-fixture'
import type { BotSidebarSelectionEntry as Entry } from './sidebar/ordering/use-bot-sidebar-selection'
import type { FolderRow } from './folders/bot-sidebar-folders'
import { BotFolderRow } from './folders/BotFolderRow'

afterEach(() => {
  cleanup()
  needsYou.count = 0
  attention.count = 0
  attention.running = { sessions: 0, runningBots: 0, doneUnread: 0 }
})

const entry = (id: string): Entry =>
  ({
    kind: 'bot',
    id,
    bot: makeTestBot({ id, name: id, folderWorkspaceId: `fw-${id}` }),
    home: makeFolderWorkspace({ id: `fw-${id}`, folderPath: `/bots/${id}` })
  }) as Entry

const makeRow = (members: Entry[], extra: Partial<FolderRow<Entry>> & { all?: Entry[] } = {}) => ({
  kind: 'folder' as const,
  id: 'folder:f1',
  folder: { id: 'f1', name: 'Ops', icon: 'Layers', folded: false, keys: [] },
  members,
  ...extra
}) as unknown as FolderRow<Entry>

function renderRow(
  props: Partial<React.ComponentProps<typeof BotFolderRow>> = {},
  row: FolderRow<Entry> = makeRow([entry('a')])
) {
  const onReview = vi.fn()
  const onToggleGlobal = vi.fn()
  const onToggleFolder = vi.fn()
  const onJumpDone = vi.fn()
  const outerClick = vi.fn()
  const utils = render(
    <ConfirmationDialogProvider>
      <TooltipProvider>
        <div onClick={outerClick}>
        <BotFolderRow
          row={row}
          permissions={new Set()}
          onReview={onReview}
          dragging={false}
          filtered={false}
          onToggleGlobal={onToggleGlobal}
          onToggleFolder={onToggleFolder}
          onJumpDone={onJumpDone}
          {...props}
        />
        </div>
      </TooltipProvider>
    </ConfirmationDialogProvider>
  )
  return { ...utils, onReview, onToggleGlobal, onToggleFolder, onJumpDone, outerClick }
}

const badge = (key: string) => document.querySelector<HTMLButtonElement>(`[data-bot-badge="${key}"]`)

describe('BotFolderRow badges', () => {
  it('renders none of the four badges at zero, and each one that is non-zero', () => {
    const { container } = renderRow()
    expect(container.querySelectorAll('[data-bot-badge]').length).toBe(0)
    cleanup()
    needsYou.count = 1
    attention.running = { sessions: 2, runningBots: 3, doneUnread: 4 }
    renderRow()
    expect([...document.querySelectorAll('[data-bot-badge]')].map((b) => b.getAttribute('data-bot-badge'))).toEqual([
      'needs',
      'running-bots',
      'running-sessions',
      'done-unread'
    ])
  })

  it('shows 9+ for counts above nine but keeps the real count in the aria-label and title', () => {
    attention.running = { sessions: 10, runningBots: 10, doneUnread: 10 }
    renderRow()
    const spinner = badge('running-sessions')!
    expect(spinner.textContent).toBe('9+')
    expect(spinner.getAttribute('aria-label')).toBe('10 running sessions')
    expect(spinner.getAttribute('title')).toBe('10 running sessions')
    const done = badge('done-unread')!
    expect(done.textContent).toBe('9+')
    expect(done.getAttribute('aria-label')).toBe('10 unread finished')
    // Boundary: count 9 is shown as-is.
    cleanup()
    attention.running = { sessions: 9, runningBots: 9, doneUnread: 9 }
    renderRow()
    expect(badge('running-bots')!.textContent).toBe('9')
  })

  it('aria-pressed follows globalPressed only for the dot and folderPressed only for the spinner', () => {
    attention.running = { sessions: 1, runningBots: 1, doneUnread: 1 }
    renderRow({ globalPressed: true, folderPressed: false })
    expect(badge('running-bots')!.getAttribute('aria-pressed')).toBe('true')
    expect(badge('running-sessions')!.getAttribute('aria-pressed')).toBe('false')
    // Needs-you and bell are not filter sources: neither carries aria-pressed, even when rendered.
    needsYou.count = 1
    cleanup()
    renderRow({ globalPressed: true, folderPressed: false })
    expect(badge('needs')).not.toBeNull()
    expect(badge('needs')!.getAttribute('aria-pressed')).toBeNull()
    expect(badge('done-unread')!.getAttribute('aria-pressed')).toBeNull()
    cleanup()
    renderRow({ globalPressed: false, folderPressed: true })
    expect(badge('running-bots')!.getAttribute('aria-pressed')).toBe('false')
    expect(badge('running-sessions')!.getAttribute('aria-pressed')).toBe('true')
  })

  it('S-STATE-1/2: both pressed at once (G+F(a)) → both aria-pressed true; neither pressed → both false; each ignores the other', () => {
    attention.running = { sessions: 1, runningBots: 1, doneUnread: 1 }
    renderRow({ globalPressed: true, folderPressed: true })
    expect(badge('running-bots')!.getAttribute('aria-pressed'), 'S-STATE-1: dot follows globalPressed only').toBe('true')
    expect(badge('running-sessions')!.getAttribute('aria-pressed'), 'S-STATE-2: ring follows folderPressed only').toBe('true')
    cleanup()
    renderRow({ globalPressed: false, folderPressed: false })
    expect(badge('running-bots')!.getAttribute('aria-pressed'), 'S-STATE-1: global false').toBe('false')
    expect(badge('running-sessions')!.getAttribute('aria-pressed'), 'S-STATE-2: folder false').toBe('false')
  })

  it('S-EXIT-2: a pressed filter badge renders at count 0 with `0`, aria-pressed=true and the count=0 label; unpressed 0 stays hidden', () => {
    // Zero counts everywhere: unpressed → neither dot nor spinner renders.
    renderRow({ globalPressed: false, folderPressed: false })
    expect(badge('running-bots')).toBeNull()
    expect(badge('running-sessions')).toBeNull()
    cleanup()
    // Pressed with a zero count → rendered as `0` with aria-pressed=true and a ring.
    const { onToggleGlobal } = renderRow({ globalPressed: true, folderPressed: false })
    const dot = badge('running-bots')!
    expect(dot.textContent).toBe('0')
    expect(dot.getAttribute('aria-pressed')).toBe('true')
    expect(dot.getAttribute('aria-label')).toBe('0 bots running')
    expect(dot.getAttribute('title')).toBe('0 bots running')
    expect(dot.className).toContain('ring-2 ring-ring/60')
    expect(badge('running-sessions'), 'spinner not pressed at 0 → hidden').toBeNull()
    fireEvent.click(dot)
    expect(onToggleGlobal).toHaveBeenCalledTimes(1)
    cleanup()
    const second = renderRow({ globalPressed: false, folderPressed: true })
    const spinner = badge('running-sessions')!
    expect(spinner.textContent).toBe('0')
    expect(spinner.getAttribute('aria-pressed')).toBe('true')
    expect(spinner.getAttribute('aria-label')).toBe('0 running sessions')
    expect(spinner.className).toContain('ring-2 ring-ring/60')
    expect(badge('running-bots'), 'dot not pressed at 0 → hidden').toBeNull()
    fireEvent.click(spinner)
    expect(second.onToggleFolder).toHaveBeenCalledTimes(1)
    cleanup()
    // Needs-you and the bell are not filter sources: pressed flags never summon them at 0.
    renderRow({ globalPressed: true, folderPressed: true })
    expect(badge('needs')).toBeNull()
    expect(badge('done-unread')).toBeNull()
  })

  it('click calls each handler once, without bubbling to the folder row', () => {
    needsYou.count = 1
    attention.running = { sessions: 1, runningBots: 1, doneUnread: 1 }
    const { onReview, onToggleGlobal, onToggleFolder, onJumpDone, outerClick } = renderRow()
    fireEvent.click(badge('needs')!)
    fireEvent.click(badge('running-bots')!)
    fireEvent.click(badge('running-sessions')!)
    fireEvent.click(badge('done-unread')!)
    expect(onReview).toHaveBeenCalledTimes(1)
    expect(onReview).toHaveBeenCalledWith(waitingReview)
    expect(onToggleGlobal).toHaveBeenCalledTimes(1)
    expect(onToggleFolder).toHaveBeenCalledTimes(1)
    expect(onJumpDone).toHaveBeenCalledTimes(1)
    expect(outerClick).not.toHaveBeenCalled()
    // sanity: a click on the folder header itself does bubble out to the wrapper (row toggle path)
    fireEvent.click(document.querySelector('[data-bot-folder-header]')!)
    expect(outerClick).toHaveBeenCalledTimes(1)
  })

  it('sizes the folder by rowMembers: a narrowed row shows all.length, not members.length', () => {
    attention.running = { sessions: 0, runningBots: 0, doneUnread: 0 }
    const a = entry('a')
    const b = entry('b')
    const c = entry('c')
    // narrowed row: visible members = 1, all = 3
    const narrowed = makeRow([a], { all: [a, b, c] }) as unknown as FolderRow<Entry> & { all: Entry[] }
    renderRow({}, narrowed)
    expect(screen.getByText('3 bots')).toBeTruthy()
    expect(screen.queryByText('1 bot')).toBeNull()
  })
})

describe('BotFolderRow on an S-DOT-7 badge-only row (members=[], all=every member)', () => {
  it('keeps the full size from `all`, shows the needs-you badge, hides dot/bell, and renders no "no match" line', () => {
    needsYou.count = 1
    attention.running = { sessions: 0, runningBots: 0, doneUnread: 0 }
    const a = entry('a')
    const b = entry('b')
    const c = entry('c')
    const badgeOnly = makeRow([], { all: [a, b, c] }) as unknown as FolderRow<Entry>
    renderRow({ filtered: true }, badgeOnly)
    // S-DOT-7 ②: 「N 个机器人」 does not shrink — reads `all`, not the empty visible members.
    expect(screen.getByText('3 bots')).toBeTruthy()
    expect(screen.queryByText('0 bots')).toBeNull()
    // The needs-you badge is shown; the dot needs a working bot and there is none; no bell.
    expect(badge('needs')).not.toBeNull()
    expect(badge('running-bots')).toBeNull()
    expect(badge('done-unread')).toBeNull()
    // S-DOT-7 ③: the badge is an action, never pressed.
    expect(badge('needs')!.getAttribute('aria-pressed')).toBeNull()
    // A kept row with no member rows is not an empty filtered folder: no "no match" line even when open.
    expect(screen.queryByText('No bots match these filters.')).toBeNull()
  })

  it('counter-case: a plain folder with zero members under a filter still shows the no-match line', () => {
    renderRow({ filtered: true }, makeRow([]))
    expect(screen.getByText('No bots match these filters.')).toBeTruthy()
  })

  it('S-DOT-7 + G (S-EXIT-2): a badge-only row under G renders the pressed dot at 0 alongside the needs-you badge', () => {
    needsYou.count = 1
    attention.running = { sessions: 0, runningBots: 0, doneUnread: 0 }
    const a = entry('a')
    const b = entry('b')
    const c = entry('c')
    const badgeOnly = makeRow([], { all: [a, b, c] }) as unknown as FolderRow<Entry>
    renderRow({ filtered: true, globalPressed: true }, badgeOnly)
    // G keeps the row for its needs-you badge (S-DOT-7); the pressed dot renders 0 (S-EXIT-2) and
    // stays the exit for G, while the needs-you badge is still an action, never pressed (S-DOT-7 ③).
    expect(screen.getByText('3 bots'), 'size still reads `all`').toBeTruthy()
    const dot = badge('running-bots')!
    expect(dot).not.toBeNull()
    expect(dot.textContent).toBe('0')
    expect(dot.getAttribute('aria-pressed')).toBe('true')
    expect(dot.className).toContain('ring-2 ring-ring/60')
    expect(badge('needs')!.getAttribute('aria-pressed')).toBeNull()
    expect(badge('running-sessions'), 'spinner not pressed (F off) → hidden at 0').toBeNull()
    expect(badge('done-unread')).toBeNull()
    expect(screen.queryByText('No bots match these filters.')).toBeNull()
  })
})
