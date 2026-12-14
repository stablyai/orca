// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { getSmartWorkspaceNameModes } from './smart-workspace-localized-options'
import { SmartWorkspaceSourceTabs } from './SmartWorkspaceSourceTabs'

afterEach(cleanup)

it('names the task source tab bar for screen readers', () => {
  render(
    <TooltipProvider>
      <SmartWorkspaceSourceTabs
        model={{ mode: 'smart', availableModes: getSmartWorkspaceNameModes() }}
        onModeChange={vi.fn()}
      />
    </TooltipProvider>
  )
  expect(screen.getByRole('tablist', { name: 'Choose task source' })).toBeTruthy()
})
