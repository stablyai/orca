// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type * as AgentPaneThreadsModule from '../activity/threads/use-agent-pane-threads'
import { SidebarActivityBody } from './sidebar-activity-body'

// The real inbox, toolbar and store, fed the inbox fixture's agents so the list (and so its toolbar) shows.
const threads = vi.hoisted(() => ({ empty: false }))
vi.mock('../activity/threads/use-agent-pane-threads', async (importOriginal) => {
  const { THREADS } = await import('../activity/sidebar/activity-inbox-v1-data-fixture')
  const storeData = { acknowledgeAgents: () => {}, unacknowledgeAgents: () => {} }
  const listed = { storeData, allThreads: THREADS }
  const none = { storeData, allThreads: [] }
  return {
    ...(await importOriginal<typeof AgentPaneThreadsModule>()),
    useAllAgentPaneThreads: () => (threads.empty ? none : listed)
  }
})

const uiSet = vi.fn().mockResolvedValue(undefined)
const LOAD_TIMEOUT = { timeout: 10_000 }

beforeAll(async () => {
  // The body lazy-loads the inbox; load its module graph once up front so each mount resolves at once.
  await import('../activity/inbox/ActivityInbox')
}, 120_000)

beforeEach(() => {
  // The filter setters only call ui.set.
  vi.stubGlobal('api', { ui: { set: uiSet } })
})

afterEach(() => {
  fireEvent(window, new PointerEvent('pointerdown', { pointerType: 'mouse' }))
  cleanup()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  threads.empty = false
  uiSet.mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function Body({ active }: { active: boolean }): React.JSX.Element {
  const readFilter = useAppStore((s) => s.agentsReadFilter)
  const setReadFilter = useAppStore((s) => s.setAgentsReadFilter)
  return (
    <TooltipProvider>
      <React.Suspense fallback={null}>
        <SidebarActivityBody
          inbox
          active={active}
          readFilter={readFilter}
          setReadFilter={setReadFilter}
          groupBy="status"
          setGroupBy={() => {}}
          query=""
          setQuery={() => {}}
        />
      </React.Suspense>
    </TooltipProvider>
  )
}

function unreadsLabelClass(unreads: HTMLElement): string | undefined {
  return unreads.querySelector('span')?.className
}

async function openStatusMenu(name = 'Filter by status'): Promise<void> {
  const trigger = await screen.findByRole('button', { name }, LOAD_TIMEOUT)
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' })
  })
}

it('keeps the Activity filters when the sidebar switches away from Activity and back', async () => {
  const { rerender } = render(<Body active />)

  fireEvent.click(await screen.findByRole('button', { name: 'Unreads' }, LOAD_TIMEOUT))
  await openStatusMenu()
  await act(async () => {
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Done' }))
  })
  expect(await screen.findByRole('button', { name: 'Filter: Done' })).toBeTruthy()

  // Another sidebar tab unmounts the inbox.
  rerender(<Body active={false} />)
  expect(screen.queryByRole('button', { name: /^Filter/ })).toBeNull()

  rerender(<Body active />)
  const trigger = await screen.findByRole('button', { name: 'Filter: Done' }, LOAD_TIMEOUT)
  // The restored filter names itself: icon, then the status, then the chevron.
  const parts = Array.from(trigger.children).map((child) =>
    child.tagName.toLowerCase() === 'svg'
      ? child.getAttribute('class')?.match(/lucide-[\w-]+/)?.[0]
      : child.textContent
  )
  expect(parts).toEqual(['lucide-list-filter', 'Done', 'lucide-chevron-down'])
  const unreads = screen.getByRole('button', { name: 'Unreads' })
  expect(unreads.getAttribute('aria-pressed')).toBe('true')
  // Still drawn filled: its tooltip must not take over the pressed data-state.
  expect(unreads.getAttribute('data-state')).toBe('on')
  // The named status takes the room: Unreads keeps its name for screen readers but shows only its icon.
  expect(unreadsLabelClass(unreads)).toBe('sr-only')
  expect(uiSet).toHaveBeenCalledWith({ activityInboxStatusFilter: 'done' })
})

it('names no status on the trigger while the filter is All', async () => {
  render(<Body active />)
  const trigger = await screen.findByRole('button', { name: 'Filter by status' }, LOAD_TIMEOUT)
  expect(trigger.textContent).toBe('')
  // Unreads keeps its visible label, cut to fit and dropped only by a narrow sidebar.
  expect(unreadsLabelClass(screen.getByRole('button', { name: 'Unreads' }))).toBe(
    'min-w-0 truncate @max-[232px]:sr-only'
  )
})

it('says caught up, not "no matching activity", when nothing is listed under a saved filter', async () => {
  threads.empty = true
  useAppStore.setState({ activityInboxStatusFilter: 'done' })
  render(<Body active />)

  expect(await screen.findByText('You’re all caught up', undefined, LOAD_TIMEOUT)).toBeTruthy()
  expect(screen.queryByText('No matching activity')).toBeNull()
  expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull()
  // The saved filter stays in view and changeable from the toolbar, not hidden with the rows.
  await openStatusMenu('Filter: Done')
  await act(async () => {
    fireEvent.click(await screen.findByRole('menuitem', { name: 'All statuses' }))
  })
  expect(useAppStore.getState().activityInboxStatusFilter).toBe('all')
  expect(screen.getByText('You’re all caught up')).toBeTruthy()
})

it('keeps focus in Activity when All statuses removes the toolbar from an empty inbox', async () => {
  threads.empty = true
  useAppStore.setState({ activityInboxStatusFilter: 'done' })
  const { container } = render(<Body active />)

  const trigger = await screen.findByRole('button', { name: 'Filter: Done' }, LOAD_TIMEOUT)
  // A synthetic pointerdown does not move focus as a real one does.
  act(() => trigger.focus())
  await openStatusMenu('Filter: Done')
  const allStatuses = await screen.findByRole('menuitem', { name: 'All statuses' })
  act(() => allStatuses.focus())
  await act(async () => {
    fireEvent.click(allStatuses)
  })

  expect(trigger.isConnected).toBe(false)
  // Lands on the list area, inside Activity, rather than the page body.
  await waitFor(() => {
    expect(container.contains(document.activeElement)).toBe(true)
  })
  expect(document.activeElement?.contains(screen.getByText('You’re all caught up'))).toBe(true)
})

it('clears status, search and Unreads together from the empty state', async () => {
  useAppStore.setState({ activityInboxStatusFilter: 'failed', agentsReadFilter: 'unread' })
  render(<Body active />)

  fireEvent.click(await screen.findByRole('button', { name: 'Search activity' }, LOAD_TIMEOUT))
  fireEvent.change(screen.getByRole('textbox', { name: 'Search activity' }), {
    target: { value: 'nothing matches this' }
  })
  fireEvent.click(await screen.findByRole('button', { name: 'Clear filters' }))

  expect(useAppStore.getState().activityInboxStatusFilter).toBe('all')
  expect(useAppStore.getState().agentsReadFilter).toBe('all')
  expect(await screen.findByRole('button', { name: 'Filter by status' })).toBeTruthy()
  expect(screen.getByRole<HTMLInputElement>('textbox', { name: 'Search activity' }).value).toBe('')
})

it('shows the Unreads tooltip on hover and keyboard focus even while status filter is All', async () => {
  render(<Body active />)
  const unreads = await screen.findByRole('button', { name: 'Unreads' }, LOAD_TIMEOUT)

  vi.useFakeTimers()
  fireEvent.pointerMove(unreads, { pointerType: 'mouse' })
  act(() => {
    vi.advanceTimersByTime(600)
  })
  expect(screen.getByRole('tooltip').textContent).toBe('Unreads')

  // Toggling on closes the hover tooltip, keeps pressed data-state, and hover still shows it.
  fireEvent.pointerDown(unreads, { pointerType: 'mouse' })
  fireEvent.pointerUp(unreads, { pointerType: 'mouse' })
  fireEvent.click(unreads)
  expect(unreads.getAttribute('aria-pressed')).toBe('true')
  expect(unreads.getAttribute('data-state')).toBe('on')
  expect(screen.queryByRole('tooltip')).toBeNull()

  fireEvent.pointerLeave(unreads, { pointerType: 'mouse' })
  fireEvent.pointerMove(unreads, { pointerType: 'mouse' })
  act(() => {
    vi.advanceTimersByTime(600)
  })
  expect(screen.getByRole('tooltip').textContent).toBe('Unreads')
  fireEvent.pointerLeave(unreads, { pointerType: 'mouse' })
  expect(screen.queryByRole('tooltip')).toBeNull()

  // Keyboard focus opens the tooltip; Escape and blur dismiss it.
  fireEvent.keyDown(window, { key: 'Tab' })
  fireEvent.focus(unreads)
  expect(screen.getByRole('tooltip').textContent).toBe('Unreads')

  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('tooltip')).toBeNull()

  fireEvent.blur(unreads)
  fireEvent.keyDown(window, { key: 'Tab' })
  fireEvent.focus(unreads)
  expect(screen.getByRole('tooltip').textContent).toBe('Unreads')

  fireEvent.blur(unreads)
  expect(screen.queryByRole('tooltip')).toBeNull()
})
