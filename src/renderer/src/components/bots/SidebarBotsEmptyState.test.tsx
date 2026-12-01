// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import type { GlobalSettings } from '../../../../shared/settings/global-settings-types'
import { SidebarBotsSection } from './SidebarBotsSection'

let settings: GlobalSettings
const decline = async (): Promise<boolean> => false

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
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function renderSection(): void {
  render(
    <ConfirmationDialogContext.Provider value={decline}>
      <TooltipProvider>
        <SidebarBotsSection onOpenBot={() => {}} />
      </TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
}

it('right-click on the onboarding card offers only Hide, which hides it for good and keeps the header', async () => {
  renderSection()

  fireEvent.contextMenu(screen.getByText('Your AI teammate'))
  expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual([
    'Hide from sidebar'
  ])

  await act(async () => {
    fireEvent.click(screen.getByRole('menuitem', { name: 'Hide from sidebar' }))
  })
  expect(settings.botsOnboardingCardHidden).toBe(true)
  expect(screen.queryByText('Your AI teammate')).toBeNull()
  expect(screen.getByText('Bots')).toBeTruthy()

  cleanup()
  renderSection()
  expect(screen.queryByText('Your AI teammate')).toBeNull()
})

it('clicking Skip hides the onboarding card with the same setting and keeps the header', async () => {
  renderSection()

  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
  })
  expect(settings.botsOnboardingCardHidden).toBe(true)
  expect(screen.queryByText('Your AI teammate')).toBeNull()
  expect(screen.getByText('Bots')).toBeTruthy()

  cleanup()
  renderSection()
  expect(screen.queryByText('Your AI teammate')).toBeNull()
})
