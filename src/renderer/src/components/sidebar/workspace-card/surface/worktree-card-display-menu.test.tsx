// @vitest-environment happy-dom

import { cleanup, fireEvent, render, screen } from '@testing-library/react'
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

it('defaults compact density to off and toggles compactSidebarDensity in settings', async () => {
  const updateSettings = vi.fn(async (updates) => {
    useAppStore.setState((state) => ({
      settings: state.settings ? { ...state.settings, ...updates } : state.settings
    }))
  })
  useAppStore.setState((state) => ({
    settings: { ...state.settings!, compactSidebarDensity: undefined },
    updateSettings
  }))
  await openCardDisplay()
  const compactDensity = screen.getByRole('menuitemcheckbox', { name: 'Compact density' })
  expect(compactDensity.getAttribute('aria-checked')).toBe('false')

  fireEvent.click(compactDensity)
  expect(updateSettings).toHaveBeenCalledWith({ compactSidebarDensity: true })
  expect(compactDensity.getAttribute('aria-checked')).toBe('true')

  fireEvent.click(compactDensity)
  expect(updateSettings).toHaveBeenCalledWith({ compactSidebarDensity: false })
  expect(compactDensity.getAttribute('aria-checked')).toBe('false')
})
