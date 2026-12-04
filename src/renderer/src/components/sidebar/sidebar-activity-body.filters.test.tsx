// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type * as AgentPaneThreadsModule from '../activity/threads/use-agent-pane-threads'
import { SidebarActivityBody } from './sidebar-activity-body'

// The real inbox, toolbar and store, fed the inbox fixture's agents so the list (and so its toolbar) shows.
vi.mock('../activity/threads/use-agent-pane-threads', async (importOriginal) => {
  const { THREADS } = await import('../activity/sidebar/activity-inbox-v1-data-fixture')
  const snapshot = {
    storeData: { acknowledgeAgents: () => {}, unacknowledgeAgents: () => {} },
    allThreads: THREADS
  }
  return {
    ...(await importOriginal<typeof AgentPaneThreadsModule>()),
    useAllAgentPaneThreads: () => snapshot
  }
})

const uiSet = vi.fn().mockResolvedValue(undefined)
const LOAD_TIMEOUT = { timeout: 10_000 }

beforeAll(async () => {
  // The body lazy-loads the inbox; load its module graph once up front so each mount resolves at once.
  await import('../activity/inbox/ActivityInbox')
}, 120_000)

beforeEach(() => {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the filter setters only call ui.set.
  ;(window as unknown as { api: unknown }).api = { ui: { set: uiSet } }
})

afterEach(() => {
  cleanup()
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

async function openStatusMenu(): Promise<void> {
  const trigger = await screen.findByRole('button', { name: 'Filter by status' }, LOAD_TIMEOUT)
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
  expect(await screen.findByRole('button', { name: 'Filter: Done' }, LOAD_TIMEOUT)).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Unreads' }).getAttribute('aria-pressed')).toBe('true')
  expect(uiSet).toHaveBeenCalledWith({ activityInboxStatusFilter: 'done' })
})
