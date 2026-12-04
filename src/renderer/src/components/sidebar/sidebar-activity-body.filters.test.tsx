// @vitest-environment happy-dom

import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { SidebarActivityBody } from './sidebar-activity-body'

const uiSet = vi.fn().mockResolvedValue(undefined)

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
    </TooltipProvider>
  )
}

async function openStatusMenu(): Promise<void> {
  const trigger = await screen.findByRole('button', { name: 'Filter by status' })
  await act(async () => {
    fireEvent.pointerDown(trigger, { button: 0, pointerType: 'mouse' })
  })
}

it('keeps the Activity filters when the sidebar switches away from Activity and back', async () => {
  const { rerender } = render(<Body active />)

  fireEvent.click(await screen.findByRole('button', { name: 'Unreads' }))
  await openStatusMenu()
  await act(async () => {
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Done' }))
  })
  expect(await screen.findByRole('button', { name: 'Filter: Done' })).toBeTruthy()

  // Another sidebar tab unmounts the inbox.
  rerender(<Body active={false} />)
  expect(screen.queryByRole('button', { name: /^Filter/ })).toBeNull()

  rerender(<Body active />)
  expect(await screen.findByRole('button', { name: 'Filter: Done' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Unreads' }).getAttribute('aria-pressed')).toBe('true')
  expect(uiSet).toHaveBeenCalledWith({ activityInboxStatusFilter: 'done' })
})
