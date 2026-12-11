// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import SidebarToolbar from './SidebarToolbar'

beforeEach(() => {
  vi.useFakeTimers()
  window.localStorage.clear()
  vi.spyOn(document, 'hasFocus').mockReturnValue(true)
  vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible')
})

afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.restoreAllMocks()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function renderToolbar(options: { appRail: boolean; boardAvailable: boolean }): HTMLElement {
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), experimentalAppRail: options.appRail },
    // Eligible for the one-time "moved" hint, so a new profile proves it never sees it.
    persistedUIReady: true,
    featureInteractions: { 'workspace-board': { firstInteractedAt: 1, interactionCount: 1 } },
    workspaceBoardUsedBeforeLaunch: true
  })
  const { container } = render(
    <TooltipProvider>
      <SidebarToolbar
        workspaceBoardAvailable={options.boardAvailable}
        workspaceBoardOpen={false}
        onWorkspaceBoardToggle={() => {}}
      />
    </TooltipProvider>
  )
  act(() => {
    vi.advanceTimersByTime(0)
  })
  return container
}

const boardButton = (): HTMLElement | null =>
  screen.queryByRole('button', { name: 'Workspace board' })
const revealButton = (): HTMLElement | null =>
  screen.queryByRole('button', { name: /^Reveal current/ })

it('keeps Reveal current and the board in the footer for an existing profile without the rail', () => {
  renderToolbar({ appRail: false, boardAvailable: true })
  expect(revealButton()).not.toBeNull()
  expect(boardButton()).not.toBeNull()
})

it('drops the board and its moved hint for a new profile', () => {
  renderToolbar({ appRail: false, boardAvailable: false })
  expect(revealButton()).not.toBeNull()
  expect(boardButton()).toBeNull()
  expect(document.querySelector('[data-workspace-board-moved-hint]')).toBeNull()
})

it.each([true, false])(
  'leaves only the account menu in the footer when the rail is on (board available: %s)',
  (boardAvailable) => {
    // The rail owns Settings, Help, Reveal current and the board toggle. Orca Cloud: the account and
    // team menu (team, billing, console) has no rail twin yet, so it stays in the footer.
    renderToolbar({ appRail: true, boardAvailable })
    expect(revealButton()).toBeNull()
    expect(boardButton()).toBeNull()
  }
)
