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
  it('switches Reset aria-describedby from Dashboard is off to the open tooltip with both labels', async () => {
    renderDashboardBlock()

    const resetButton = screen.getByRole('button', {
      name: /Reset Toggle agent dashboard to default/i
    })
    const statusElement = screen.getByText('Dashboard is off')

    // Tooltip closed: aria-describedby resolves directly to the visible dashboardOff status element.
    const closedDescribedBy = resetButton.getAttribute('aria-describedby')
    expect(closedDescribedBy).toBe(statusElement.id)
    expect(getAccessibleDescriptionText(resetButton)).toContain('Dashboard is off')

    // Open the Radix tooltip via pointer hover; Radix binds aria-describedby to the role=tooltip element.
    fireEvent.pointerMove(resetButton)
    fireEvent.mouseEnter(resetButton)

    await waitFor(() => {
      expect(resetButton.getAttribute('data-state')).toMatch(/open/)
    })

    const tooltip = screen.getByRole('tooltip')
    const openDescribedBy = resetButton.getAttribute('aria-describedby')
    expect(openDescribedBy).not.toBe(closedDescribedBy)
    expect(openDescribedBy).toBe(tooltip.id)
    expect(tooltip.textContent).toContain('Reset to default')
    expect(tooltip.textContent).toContain('Dashboard is off')
    expect(getAccessibleDescriptionText(resetButton)).toContain('Reset to default')
    expect(getAccessibleDescriptionText(resetButton)).toContain('Dashboard is off')
  })

  it('omits aria-describedby when closed on editable modified rows and binds to the tooltip when open', async () => {
    renderDashboardBlock({ clearOnly: false, modified: true })

    const resetButton = screen.getByRole('button', {
      name: /Reset Toggle agent dashboard to default/i
    })

    expect(resetButton.getAttribute('aria-describedby')).toBeNull()

    fireEvent.pointerMove(resetButton)
    fireEvent.mouseEnter(resetButton)

    await waitFor(() => {
      expect(resetButton.getAttribute('data-state')).toMatch(/open/)
    })

    const tooltip = screen.getByRole('tooltip')
    expect(resetButton.getAttribute('aria-describedby')).toBe(tooltip.id)
    expect(tooltip.textContent).toContain('Reset to default')
    expect(tooltip.textContent).not.toContain('Dashboard is off')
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

  it('keeps clearOnly narrow controls flex-nowrap beside min-w-0 keycaps', () => {
    renderDashboardBlock({ clearOnly: true, modified: true })

    const resetButton = screen.getByRole('button', {
      name: /Reset Toggle agent dashboard to default/i
    })
    const actionGroup = resetButton.parentElement
    const controlsBar = actionGroup?.parentElement
    const keyCapsContainer = controlsBar?.querySelector('span.min-w-0')

    expect(controlsBar?.className).toContain('@max-[416px]/shortcut-row:flex-nowrap')
    expect(controlsBar?.className).not.toContain('@max-[416px]/shortcut-row:flex-wrap')
    expect(actionGroup?.className).toContain('shrink-0')
    expect(actionGroup?.className).not.toContain('can-hover:@max-[416px]/shortcut-row:absolute')
    expect(keyCapsContainer).not.toBeNull()
  })

  it('overlays editable hover actions below 416px only under can-hover and aligns sub-rows with -mx-2 pr-2', () => {
    renderDashboardBlock({
      clearOnly: false,
      modified: true,
      effective: ['Mod+Alt+Shift+K', 'Mod+Alt+Shift+C']
    })

    const resetButton = screen.getByRole('button', {
      name: /Reset Toggle agent dashboard to default/i
    })
    const actionGroup = resetButton.parentElement
    const controlsBar = actionGroup?.parentElement
    const rowSurface = controlsBar?.parentElement?.parentElement

    expect(rowSurface?.className).toContain('relative')
    expect(rowSurface?.className).toContain('-mx-2')
    expect(rowSurface?.className).toContain('px-2')
    expect(actionGroup?.className).toContain('can-hover:@max-[416px]/shortcut-row:absolute')
    expect(actionGroup?.className).toContain('can-hover:@max-[416px]/shortcut-row:top-1')
    expect(actionGroup?.className).toContain('can-hover:@max-[416px]/shortcut-row:right-0')
    expect(actionGroup?.className).toContain('can-hover:@max-[416px]/shortcut-row:bg-card')
    expect(actionGroup?.className).toContain('can-hover:@max-[416px]/shortcut-row:pl-2')
    expect(actionGroup?.className).toContain('can-hover:pointer-events-none')
    expect(actionGroup?.className).toContain('can-hover:group-hover/shortcut:pointer-events-auto')
    expect(actionGroup?.className).toContain(
      'can-hover:group-focus-within/shortcut:pointer-events-auto'
    )

    const removeSecondBinding = screen.getByRole('button', {
      name: /Remove Toggle agent dashboard shortcut 2/i
    })
    const subRow = removeSecondBinding.closest('.group\\/binding')
    expect(subRow?.className).toContain('-mx-2')
    expect(subRow?.className).toContain('pr-2')
  })
})
