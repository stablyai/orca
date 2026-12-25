// @vitest-environment happy-dom
import type { ReactElement } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent, { type UserEvent } from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BotSidebarOptionsMenu } from '@/components/bots/sidebar/BotSidebarOptionsMenu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { repo } from '../grouping/worktree-list-groups-test-fixtures'
import SidebarFilter from './SidebarFilter'
import SidebarWorkspaceOptionsMenu from './SidebarWorkspaceOptionsMenu'

beforeEach(() => {
  const call = vi.fn(async () => ({ ok: true, result: { bots: [] } }))
  vi.stubGlobal('api', {
    ...window.api,
    ui: { set: vi.fn(async () => undefined) },
    runtime: { call }
  })
  useAppStore.setState({ repos: [repo, { ...repo, id: 'recipes', displayName: 'recipe-box' }] })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

async function openMenu(menu: ReactElement, trigger: string): Promise<UserEvent> {
  const user = userEvent.setup()
  render(<TooltipProvider>{menu}</TooltipProvider>)
  screen.getByRole('button', { name: trigger }).focus()
  await user.keyboard('{Enter}')
  await screen.findAllByText(/^Hide popped-out/)
  return user
}

async function pressAndLandOn(user: UserEvent, key: string, label: RegExp): Promise<void> {
  await user.keyboard(key)
  await waitFor(() => expect(document.activeElement?.textContent).toMatch(label))
}

it.each([
  ['Bot options', <BotSidebarOptionsMenu key="menu" entries={[]} />, /^Hide sleeping workers/],
  ['Workspace options', <SidebarWorkspaceOptionsMenu key="menu" />, /^Hide detached HEAD/]
])('%s: arrow keys stop on the switches and Space flips one', async (trigger, menu, second) => {
  const user = await openMenu(menu, trigger)
  screen.getByRole('menuitem', { name: 'Customize sidebar' }).focus()
  await pressAndLandOn(user, '{ArrowUp}', /^Hide popped-out/)
  await pressAndLandOn(user, '{ArrowUp}', second)
  await user.keyboard(' ')
  expect(document.activeElement?.getAttribute('aria-checked')).toBe('true')
})

it('board filter: Arrow Up leaves the project search only from its start', async () => {
  const user = await openMenu(<SidebarFilter />, 'Filter workspaces')
  const search = screen.getByRole<HTMLInputElement>('combobox')
  await user.keyboard('re{ArrowUp}')
  expect(document.activeElement).toBe(search)
  search.setSelectionRange(0, 0)
  await user.keyboard('{Shift>}{ArrowUp}{/Shift}')
  expect(document.activeElement).toBe(search)

  await pressAndLandOn(user, '{ArrowUp}', /^Hide popped-out/)
  await user.keyboard('{ArrowDown}')
  expect(document.activeElement).toBe(search)
})
