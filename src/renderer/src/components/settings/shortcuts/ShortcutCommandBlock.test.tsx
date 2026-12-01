// @vitest-environment happy-dom

import type React from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getKeybindingDefinition } from '../../../../../shared/keybindings/definitions'
import type { KeybindingDefinition } from '../../../../../shared/keybindings/types'
import { TooltipProvider } from '../../ui/tooltip'
import { ShortcutCommandBlock } from './ShortcutCommandBlock'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function requireDashboardDefinition(): KeybindingDefinition {
  const definition = getKeybindingDefinition('dashboard.toggle')
  if (!definition) {
    throw new Error('dashboard.toggle must stay registered')
  }
  return definition
}

function getAccessibleDescriptionText(element: HTMLElement): string {
  const describedBy = element.getAttribute('aria-describedby')
  if (!describedBy) {
    return ''
  }
  return describedBy
    .trim()
    .split(/\s+/)
    .map((id) => document.getElementById(id)?.textContent ?? '')
    .join(' ')
    .trim()
}

function renderDashboardBlock(
  overrides: Partial<React.ComponentProps<typeof ShortcutCommandBlock>> = {}
) {
  const item = requireDashboardDefinition()
  return render(
    <TooltipProvider delayDuration={0}>
      <ShortcutCommandBlock
        item={item}
        groupTitle="Global"
        platform="win32"
        effective={['Mod+Alt+Shift+J']}
        modified
        clearOnly
        warnings={[]}
        previousBindings={[]}
        recordingBindingIndex={null}
        onStartRecordingAt={vi.fn()}
        onAppendBinding={vi.fn()}
        onCancelRecording={vi.fn()}
        onCapture={vi.fn()}
        onClearError={vi.fn()}
        onRemoveBindingAt={vi.fn()}
        onResetAction={vi.fn()}
        onDisableAction={vi.fn()}
        onEnableAction={vi.fn()}
        {...overrides}
      />
    </TooltipProvider>
  )
}

describe('ShortcutCommandBlock clearOnly accessibility and metadata', () => {
  it('keeps Dashboard is off in Reset accessible description when tooltip is closed and when open', async () => {
    renderDashboardBlock()

    const resetButton = screen.getByRole('button', {
      name: /Reset Toggle agent dashboard to default/i
    })

    // Tooltip closed: aria-describedby resolves directly to the visible dashboardOff status element.
    expect(getAccessibleDescriptionText(resetButton)).toContain('Dashboard is off')

    // Open the Radix tooltip via pointer hover; Radix replaces aria-describedby with TooltipContent's id.
    fireEvent.pointerMove(resetButton)
    fireEvent.mouseEnter(resetButton)

    await waitFor(() => {
      expect(resetButton.getAttribute('data-state')).toMatch(/open/)
    })

    expect(getAccessibleDescriptionText(resetButton)).toContain('Dashboard is off')
  })

  it('hides the Modified badge on clearOnly rows while showing it on editable modified rows', () => {
    const { rerender } = renderDashboardBlock({ clearOnly: true, modified: true })
    expect(screen.queryByText('Modified')).toBeNull()

    const item = requireDashboardDefinition()
    rerender(
      <TooltipProvider delayDuration={0}>
        <ShortcutCommandBlock
          item={item}
          groupTitle="Global"
          platform="win32"
          effective={['Mod+Alt+Shift+J']}
          modified
          clearOnly={false}
          warnings={[]}
          previousBindings={[]}
          recordingBindingIndex={null}
          onStartRecordingAt={vi.fn()}
          onAppendBinding={vi.fn()}
          onCancelRecording={vi.fn()}
          onCapture={vi.fn()}
          onClearError={vi.fn()}
          onRemoveBindingAt={vi.fn()}
          onResetAction={vi.fn()}
          onDisableAction={vi.fn()}
          onEnableAction={vi.fn()}
        />
      </TooltipProvider>
    )
    expect(screen.getByText('Modified')).not.toBeNull()
  })
})
