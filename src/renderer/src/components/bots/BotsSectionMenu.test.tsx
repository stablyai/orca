// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { turnOffBots } from './bots-section-switch'
import { SidebarBotsSection } from './SidebarBotsSection'

type ToastOptions = { action?: { onClick?: (event: unknown) => void } }
const toastAction = vi.hoisted(() => {
  const captured: { undo: (() => void) | null } = { undo: null }
  return captured
})
vi.mock('sonner', () => ({
  toast: Object.assign(
    vi.fn((_title: string, options?: ToastOptions) => {
      const onClick = options?.action?.onClick
      toastAction.undo = onClick ? () => onClick(undefined) : null
    }),
    { error: vi.fn() }
  )
}))

let settings: GlobalSettings
const accept = async (): Promise<boolean> => true

beforeEach(() => {
  settings = getDefaultSettings('/fixture')
  useAppStore.setState({
    settings,
    updateSettings: async (updates) => {
      settings = { ...settings, ...updates }
      useAppStore.setState({ settings })
    }
  })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  toastAction.undo = null
  vi.mocked(toast).mockClear()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

it('turns the existing bots switch off without asking when there are no bots, and Undo turns it back on', async () => {
  const confirm = vi.fn(async () => true)
  expect(await turnOffBots(confirm, false)).toBe(true)
  expect(confirm).not.toHaveBeenCalled()
  expect(settings.botsEnabled).toBe(false)

  toastAction.undo?.()
  await Promise.resolve()
  expect(settings.botsEnabled).toBe(true)
})

it('shows no toast when the write did not land', async () => {
  useAppStore.setState({ updateSettings: async () => {} })
  expect(await turnOffBots(accept, false)).toBe(false)
  expect(toast).not.toHaveBeenCalled()
})

it('asks first when there are bots, and leaves them on when declined', async () => {
  const decline = vi.fn(async () => false)
  expect(await turnOffBots(decline, true)).toBe(false)
  expect(decline).toHaveBeenCalledOnce()
  expect(settings.botsEnabled).toBe(true)
  expect(toast).not.toHaveBeenCalled()

  expect(await turnOffBots(async () => true, true)).toBe(true)
  expect(settings.botsEnabled).toBe(false)
})

function renderSection(): void {
  render(
    <ConfirmationDialogContext.Provider value={accept}>
      <TooltipProvider>
        <SidebarBotsSection onOpenBot={() => {}} />
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
}

function menuItems(): string[] {
  return screen.queryAllByRole('menuitem').map((item) => item.textContent ?? '')
}

it('right-click on the header and on the card opens the same menu, and Hide this card keeps it hidden', async () => {
  renderSection()
  const expected = ['Hide this card', 'Turn off bots', 'Bot settings…']

  fireEvent.contextMenu(screen.getByText('Your AI teammate'))
  expect(menuItems()).toEqual(expected)
  fireEvent.keyDown(document.activeElement ?? document.body, { key: 'Escape' })

  fireEvent.contextMenu(screen.getByText('Bots'))
  expect(menuItems()).toEqual(expected)

  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide this card' }))
  })
  expect(settings.botsOnboardingCardHidden).toBe(true)
  expect(screen.queryByText('Your AI teammate')).toBeNull()
  expect(screen.getByText('Bots')).toBeTruthy()

  fireEvent.contextMenu(screen.getByText('Bots'))
  expect(menuItems()).toEqual(['Turn off bots', 'Bot settings…'])
})

it('a web client, which has no Settings › Bots, offers only Hide this card and no header menu after it', async () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  renderSection()

  fireEvent.contextMenu(screen.getByText('Your AI teammate'))
  expect(menuItems()).toEqual(['Hide this card'])
  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide this card' }))
  })
  expect(settings.botsOnboardingCardHidden).toBe(true)

  fireEvent.contextMenu(screen.getByText('Bots'))
  expect(menuItems()).toEqual([])
})
