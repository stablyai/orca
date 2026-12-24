// @vitest-environment happy-dom
import type { ReactElement } from 'react'
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BotSidebarOptionsMenu } from '@/components/bots/BotSidebarOptionsMenu'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { repo } from '../grouping/worktree-list-groups-test-fixtures'
import SidebarFilter from './SidebarFilter'
import SidebarWorkspaceOptionsMenu from './SidebarWorkspaceOptionsMenu'

beforeEach(() => {
  vi.stubGlobal('api', {
    ...window.api,
    ui: { set: vi.fn(async () => undefined) },
    runtime: {
      call: vi.fn(async () => ({ ok: false, error: { code: 'unavailable', message: '' } }))
    }
  })
  useAppStore.setState({
    showSleepingWorkspaces: true,
    hideDefaultBranchWorkspace: false,
    repos: [
      { ...repo, id: 'weather', displayName: 'weather-app' },
      { ...repo, id: 'recipes', displayName: 'recipe-box' }
    ]
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const focused = (): string => document.activeElement?.textContent ?? ''

async function openMenu(menu: ReactElement, trigger: string) {
  const user = userEvent.setup()
  render(<TooltipProvider>{menu}</TooltipProvider>)
  screen.getByRole('button', { name: trigger }).focus()
  await user.keyboard('{Enter}')
  await screen.findAllByText(/^Hide sleeping/)
  return user
}

/** Rows focused by pressing `key` until focus stops moving. */
async function walk(user: ReturnType<typeof userEvent.setup>, key: string): Promise<string[]> {
  const seen: string[] = []
  for (;;) {
    const before = document.activeElement
    await user.keyboard(key)
    // Radix moves focus on the next task.
    await new Promise((resolve) => setTimeout(resolve, 0))
    if (document.activeElement === before) {
      return seen
    }
    seen.push(focused())
  }
}

async function expectKeysFlipFocusedSwitch(
  user: ReturnType<typeof userEvent.setup>
): Promise<void> {
  const row = document.activeElement
  expect(row?.getAttribute('aria-checked')).toBe('false')
  await user.keyboard(' ')
  expect(row?.getAttribute('aria-checked')).toBe('true')
  await user.keyboard('{Enter}')
  expect(row?.getAttribute('aria-checked')).toBe('false')
  expect(document.activeElement).toBe(row)
  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
}

it.each([
  {
    trigger: 'Bot options',
    menu: <BotSidebarOptionsMenu entries={[]} />,
    switches: [
      'Hide sleeping bots',
      'Hide paused bots',
      'Hide sleeping workers',
      'Hide popped-out bots'
    ]
  },
  {
    trigger: 'Workspace options',
    menu: <SidebarWorkspaceOptionsMenu />,
    switches: [
      'Hide sleeping',
      'Hide default branch',
      'Hide automation-created',
      'Hide CLI-created',
      'Hide other-client workspaces',
      'Hide detached HEAD',
      'Hide popped-out workspaces'
    ]
  }
])('arrow keys reach every switch in $trigger', async ({ trigger, menu, switches }) => {
  const user = await openMenu(menu, trigger)
  // Rows that load after the menu opens can leave focus on the bottom row.
  await walk(user, '{ArrowUp}')
  const rows = await walk(user, '{ArrowDown}')
  expect(rows.slice(-switches.length - 1)).toEqual([...switches, 'Customize sidebar'])
  await user.keyboard('{ArrowUp}')
  await waitFor(() => expect(focused()).toBe(switches.at(-1)))
  await expectKeysFlipFocusedSwitch(user)
})

it('board filter: arrows go from the project search to every switch and back', async () => {
  const user = await openMenu(<SidebarFilter />, 'Filter workspaces')
  const search = screen.getByRole('combobox')
  expect(document.activeElement).toBe(search)

  const up = await walk(user, '{ArrowUp}')
  expect(up).toEqual([
    'Hide popped-out workspaces',
    'Hide detached HEAD',
    'Hide CLI-created',
    'Hide automation-created',
    'Hide default branch',
    expect.stringMatching(/^Hide sleeping/)
  ])
  await walk(user, '{ArrowDown}')
  expect(document.activeElement).toBe(search)

  await user.hover(screen.getByRole('menuitemcheckbox', { name: 'Hide default branch' }))
  await user.keyboard('wea')
  expect(search).toHaveProperty('value', 'wea')

  await walk(user, '{ArrowUp}')
  await expectKeysFlipFocusedSwitch(user)
})
