// @vitest-environment happy-dom

import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import { AutomaticUpdatesSetting } from './AutomaticUpdatesSetting'

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

// Sighted keyboard users must be able to read what the chosen mode does without a pointer.
it('opens the mode description when a mode gets keyboard focus', async () => {
  useAppStore.setState({ settings: getDefaultSettings('/home/test') })
  render(
    <TooltipProvider>
      <AutomaticUpdatesSetting />
    </TooltipProvider>
  )
  const selected = screen.getByRole('radio', { checked: true })

  await act(async () => {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab' }))
    selected.focus()
  })

  expect(screen.getByRole('tooltip').textContent).toContain(
    'Checks in the background and notifies you when an update is ready.'
  )
})
