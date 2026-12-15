// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useAppStore } from '@/store'
import { WorktreeCardDisplayMenuItem } from './worktree-card-display-menu'

beforeEach(() => {
  vi.stubGlobal('api', { ui: { set: vi.fn(async () => undefined) } })
})

afterEach(() => {
  vi.unstubAllGlobals()
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

async function openCardDisplay(): Promise<void> {
  render(
    <DropdownMenu open>
      <DropdownMenuTrigger>Options</DropdownMenuTrigger>
      <DropdownMenuContent>
        <WorktreeCardDisplayMenuItem preserveWorkspaceBoardOpen={false} />
      </DropdownMenuContent>
    </DropdownMenu>
  )
  const trigger = screen.getByRole('menuitem', { name: 'Card display' })
  trigger.focus()
  fireEvent.keyDown(trigger, { key: 'ArrowRight' })
  await screen.findByRole('group', { name: 'Links' })
}

it('groups rows under Workspace, Links and Agents', async () => {
  useAppStore.setState({ groupBy: 'none', worktreeCardProperties: [] })
  await openCardDisplay()
  const rowsIn = (name: string): string[] =>
    Array.from(
      screen.getByRole('group', { name }).querySelectorAll('[role="menuitemcheckbox"]'),
      (row) => row.textContent ?? ''
    )
  expect(rowsIn('Workspace')).toEqual(['Project icon', 'Branch'])
  expect(rowsIn('Links')).toEqual(['Issues', 'PR/MR', 'Notes'])
  expect(rowsIn('Agents')).toEqual(['Status', 'Model'])
  expect(screen.getByRole('menuitem', { name: 'More' })).toBeTruthy()
})

it('reports a partial tracker set as mixed and turns all three on from it', async () => {
  useAppStore.setState({ groupBy: 'none', worktreeCardProperties: ['jira-issue', 'ports'] })
  await openCardDisplay()
  const issues = screen.getByRole('menuitemcheckbox', { name: 'Issues' })
  expect(issues.getAttribute('aria-checked')).toBe('mixed')

  const trackersOn = (): string[] =>
    useAppStore
      .getState()
      .worktreeCardProperties.filter((id) => ['issue', 'linear-issue', 'jira-issue'].includes(id))
      .sort()

  fireEvent.click(issues)
  expect(trackersOn()).toEqual(['issue', 'jira-issue', 'linear-issue'])
  expect(issues.getAttribute('aria-checked')).toBe('true')

  fireEvent.click(issues)
  expect(trackersOn()).toEqual([])
  expect(useAppStore.getState().worktreeCardProperties).toContain('ports')
  expect(issues.getAttribute('aria-checked')).toBe('false')
})

it('opens and closes More from the keyboard and toggles Issues with Space', async () => {
  useAppStore.setState({ groupBy: 'none', worktreeCardProperties: [] })
  await openCardDisplay()
  const more = screen.getByRole('menuitem', { name: 'More' })
  more.focus()
  fireEvent.keyDown(more, { key: 'ArrowRight' })
  expect(await screen.findByRole('group', { name: 'Trackers' })).toBeTruthy()
  fireEvent.keyDown(screen.getByRole('menuitemcheckbox', { name: 'GitHub' }), { key: 'ArrowLeft' })
  await waitFor(() => expect(screen.queryByRole('group', { name: 'Trackers' })).toBeNull())

  const issues = screen.getByRole('menuitemcheckbox', { name: 'Issues' })
  issues.focus()
  fireEvent.keyDown(issues, { key: ' ' })
  await waitFor(() => expect(issues.getAttribute('aria-checked')).toBe('true'))
})
