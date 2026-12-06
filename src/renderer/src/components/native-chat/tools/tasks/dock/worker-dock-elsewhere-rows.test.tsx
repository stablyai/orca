// @vitest-environment happy-dom
import '@testing-library/jest-dom/vitest'
import { act, cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorkerDockElsewhereEntry } from '../../../../../../../shared/orchestration/dock/worker-dock'
import { NativeChatBackgroundTasksStatus } from '../NativeChatBackgroundTasksStatus'
import type { WorkerDockRowView } from './WorkerDockRow'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

const chats = (count: number): WorkerDockElsewhereEntry[] =>
  Array.from({ length: count }, (_, index) => ({
    source: `chat-${index + 1}`,
    sessionId: `chat-${index + 1}`,
    workspaceId: 'workspace-1',
    running: 1,
    title: `Chat ${index + 1}`
  }))

function worker(id: string): WorkerDockRowView {
  return {
    id: `home/source/worker/${id}`,
    dispatchId: `attempt-${id}`,
    source: 'source',
    kind: 'worker',
    name: `Worker ${id}`,
    title: `Review change ${id}`,
    model: null,
    state: 'running',
    changedAt: 100,
    startedAt: 0,
    reason: null,
    settlement: null,
    resultId: null,
    stoppable: true,
    ownerActionsAvailable: true
  }
}

type Props = ComponentProps<typeof NativeChatBackgroundTasksStatus>

function tray(props: Partial<Props>) {
  const all: Props = {
    sessionId: 'session-1',
    tasks: [],
    settledTasks: [],
    supportsTaskStop: true,
    offersStopAll: false,
    stoppingTaskIds: new Set(),
    stoppingAll: false,
    indicatorActive: true,
    isVisible: true,
    expanded: true,
    onExpandedChange: () => {},
    onStop: () => {},
    workerRows: new Map(),
    workerIdentities: [],
    onOpenElsewhere: () => {},
    ...props
  }
  return (
    <TooltipProvider>
      <NativeChatBackgroundTasksStatus {...all} />
    </TooltipProvider>
  )
}

/** The card's list as laid out: a 312 px viewport of 52 px rows, so the virtualizer has a window
 *  and the scroll anchor has row positions. */
function laidOut() {
  const row = (element: HTMLElement) => element.dataset.index !== undefined
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.getAttribute('role') === 'region' ? 312 : row(this) ? 52 : 0
  })
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(400)
  vi.spyOn(HTMLElement.prototype, 'clientHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.getAttribute('role') === 'region' ? 312 : 0
  })
  // The list's full height: its rows' total (the virtual container's height, or every row drawn).
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.getAttribute('role') === 'region'
      ? Math.max(
          ...[...this.querySelectorAll<HTMLElement>(':scope > div')].map(
            (child) => Number.parseFloat(child.style.height) || 0
          ),
          this.querySelectorAll('[data-index]').length * 52
        )
      : 0
  })
  // A browser reports a programmatic scroll with a scroll event, which moves the window.
  vi.spyOn(HTMLElement.prototype, 'scrollTo').mockImplementation(function (
    this: HTMLElement,
    options?: ScrollToOptions | number
  ) {
    this.scrollTop = typeof options === 'object' ? (options.top ?? this.scrollTop) : this.scrollTop
    this.dispatchEvent(new Event('scroll'))
  })
  vi.spyOn(HTMLElement.prototype, 'offsetTop', 'get').mockImplementation(function (
    this: HTMLElement
  ) {
    return row(this) ? Number(this.dataset.index) * 52 : 0
  })
}

const otherRows = () => [
  ...document.querySelectorAll<HTMLElement>('[data-worker-dock-elsewhere] [data-worker-dock-open]')
]
const pill = () => document.querySelector<HTMLElement>('[data-worker-dock-pill]')!
const viewport = () => document.querySelector<HTMLElement>('[role="region"].overflow-y-auto')!

it('lists every other chat in the open card, and the last one opens its chat', () => {
  const onOpenElsewhere = vi.fn()
  const seven = chats(7)
  render(tray({ elsewhere: seven, onOpenElsewhere }))
  const rows = otherRows()
  expect(rows.map((row) => row.textContent)).toEqual(
    seven.map((chat) => expect.stringContaining(chat.title!))
  )
  fireEvent.click(rows[6]!)
  expect(onOpenElsewhere).toHaveBeenCalledWith(seven[6], rows[6])
})

it('draws only a window of the rows when more than 30 other chats are listed', () => {
  laidOut()
  render(tray({ elsewhere: chats(107) }))
  const drawn = document.querySelectorAll('[data-worker-dock-elsewhere] [data-worker-dock-row]')
  expect(drawn.length).toBeGreaterThan(0)
  expect(drawn.length).toBeLessThan(30)
})

it('the keyboard reaches the last of more than 30 other chats, and Home returns to the first', async () => {
  laidOut()
  const many = chats(40)
  render(tray({ elsewhere: many }))
  fireEvent.keyDown(pill(), { key: 'ArrowDown' })
  await waitFor(() => expect(document.activeElement).toBe(otherRows()[0]))
  fireEvent.keyDown(document.activeElement!, { key: 'End' })
  await waitFor(() =>
    expect(document.activeElement).toHaveAttribute('data-worker-dock-open', 'elsewhere:chat-40')
  )
  fireEvent.keyDown(document.activeElement!, { key: 'Home' })
  await waitFor(() =>
    expect(document.activeElement).toHaveAttribute('data-worker-dock-open', 'elsewhere:chat-1')
  )
})

it('a live update keeps the list where it was scrolled among the other chats', () => {
  laidOut()
  const own = [worker('a'), worker('b')]
  const props = { workerIdentities: own, elsewhere: chats(7) }
  const { rerender } = render(tray({ ...props, workerRows: new Map(own.map((r) => [r.id, r])) }))
  const list = viewport()
  // Past the second worker, then on into the other chats.
  for (const top of [60, 300]) {
    list.scrollTop = top
    fireEvent.scroll(list)
  }
  // A new snapshot of the same rows (a rename, a worker's progress).
  act(() => rerender(tray({ ...props, workerRows: new Map(own.map((r) => [r.id, { ...r }])) })))
  expect(list.scrollTop).toBe(300)
})

it('a live update keeps a windowed list where one jump scrolled it among the other chats', () => {
  laidOut()
  const own = [worker('a'), worker('b')]
  const props = { workerIdentities: own, elsewhere: chats(40) }
  const { rerender } = render(tray({ ...props, workerRows: new Map(own.map((r) => [r.id, r])) }))
  const list = viewport()
  // Past the second worker, then far down in one move (a scrollbar drag), before the window follows.
  for (const top of [60, 1500]) {
    list.scrollTop = top
    fireEvent.scroll(list)
  }
  act(() => rerender(tray({ ...props, workerRows: new Map(own.map((r) => [r.id, { ...r }])) })))
  expect(list.scrollTop).toBe(1500)
})

it('the chat in view stays put when this chat’s first worker arrives and its note goes away', () => {
  laidOut()
  const list = () => viewport()
  // Where a row shows in the viewport: its offset in the rows' container, plus anything scrolled
  // above that container (the note, when it sits in the list), less the scroll.
  const shownAt = (id: string) => {
    const row = document
      .querySelector(`[data-worker-dock-row="${id}"]`)!
      .closest<HTMLElement>('[data-index]')!
    const above = list().querySelector(':scope > p') ? 30 : 0
    return above + row.offsetTop - list().scrollTop
  }
  const props = { elsewhere: chats(12), incomplete: true }
  const { rerender } = render(tray(props))
  list().scrollTop = 300
  fireEvent.scroll(list())
  const before = shownAt('elsewhere:chat-6')
  const own = [worker('a')]
  act(() =>
    rerender(
      tray({
        ...props,
        workerIdentities: own,
        workerRows: new Map(own.map((r) => [r.id, r]))
      })
    )
  )
  expect(shownAt('elsewhere:chat-6')).toBe(before)
})
