// @vitest-environment happy-dom

import React, { useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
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

  it('moves focus to Add shortcut when Reset from the narrow menu clears a no-default binding', async () => {
    const item = requireDashboardDefinition()

    function StatefulBlock(): React.JSX.Element {
      const [effective, setEffective] = useState<readonly string[]>(['Mod+Alt+Shift+C'])
      const [modified, setModified] = useState(true)
      return (
        <TooltipProvider delayDuration={0}>
          <ShortcutCommandBlock
            item={item}
            groupTitle="Global"
            platform="win32"
            effective={effective}
            modified={modified}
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
            onResetAction={() => {
              setEffective([])
              setModified(false)
            }}
            onDisableAction={vi.fn()}
            onEnableAction={vi.fn()}
          />
        </TooltipProvider>
      )
    }

    render(<StatefulBlock />)

    const menuTrigger = screen.getByRole('button', {
      name: /Actions for Toggle agent dashboard/i
    })
    fireEvent.pointerDown(menuTrigger, { button: 0, ctrlKey: false })
    fireEvent.click(menuTrigger)

    const resetItem = await screen.findByRole('menuitem', { name: 'Reset to default' })
    fireEvent.click(resetItem)

    await waitFor(() => {
      expect(
        screen.queryByRole('button', { name: /Actions for Toggle agent dashboard/i })
      ).toBeNull()
      const addButton = screen.getByRole('button', {
        name: /Add shortcut for Toggle agent dashboard/i
      })
      expect(document.activeElement).toBe(addButton)
      expect(document.activeElement).not.toBe(document.body)
    })
  })

  it('restores focus on Escape, transfers focus on Add another shortcut, and omits menu when no actions apply', async () => {
    const item = requireDashboardDefinition()

    function StatefulMenuBlock(): React.JSX.Element {
      const [recordingBindingIndex, setRecordingBindingIndex] = useState<number | null>(null)
      return (
        <TooltipProvider delayDuration={0}>
          <ShortcutCommandBlock
            item={item}
            groupTitle="Global"
            platform="win32"
            effective={['Mod+Alt+Shift+C']}
            modified
            clearOnly={false}
            warnings={[]}
            previousBindings={[]}
            recordingBindingIndex={recordingBindingIndex}
            onStartRecordingAt={vi.fn()}
            onAppendBinding={() => setRecordingBindingIndex(1)}
            onCancelRecording={() => setRecordingBindingIndex(null)}
            onCapture={vi.fn()}
            onClearError={vi.fn()}
            onRemoveBindingAt={vi.fn()}
            onResetAction={vi.fn()}
            onDisableAction={vi.fn()}
            onEnableAction={vi.fn()}
          />
        </TooltipProvider>
      )
    }

    const { unmount } = render(<StatefulMenuBlock />)

    const menuTrigger = screen.getByRole('button', {
      name: /Actions for Toggle agent dashboard/i
    })
    fireEvent.pointerDown(menuTrigger, { button: 0, ctrlKey: false })
    fireEvent.click(menuTrigger)

    const addAnotherItem = await screen.findByRole('menuitem', { name: 'Add another shortcut' })
    fireEvent.keyDown(addAnotherItem, { key: 'Escape' })

    await waitFor(() => {
      expect(screen.queryByRole('menu')).toBeNull()
      expect(document.activeElement).toBe(menuTrigger)
    })

    fireEvent.pointerDown(menuTrigger, { button: 0, ctrlKey: false })
    fireEvent.click(menuTrigger)

    const appendItem = await screen.findByRole('menuitem', { name: 'Add another shortcut' })
    fireEvent.click(appendItem)

    await waitFor(() => {
      const recorderButton = screen.getByRole('button', {
        name: /Press shortcut keys for Toggle agent dashboard/i
      })
      expect(document.activeElement).toBe(recorderButton)
    })

    unmount()

    // Unbound and unmodified rows have no menu actions; recording the first chord on an unbound row also omits the menu.
    const { rerender } = renderDashboardBlock({
      clearOnly: false,
      effective: [],
      modified: false,
      recordingBindingIndex: null
    })
    expect(screen.queryByRole('button', { name: /Actions for Toggle agent dashboard/i })).toBeNull()

    rerender(
      <TooltipProvider delayDuration={0}>
        <ShortcutCommandBlock
          item={item}
          groupTitle="Global"
          platform="win32"
          effective={[]}
          modified
          clearOnly={false}
          warnings={[]}
          previousBindings={[]}
          recordingBindingIndex={0}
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
    expect(screen.queryByRole('button', { name: /Actions for Toggle agent dashboard/i })).toBeNull()
  })

  it('disarms pending fallback focus when Reset keeps the narrow menu mounted', async () => {
    const item = requireDashboardDefinition()
    const onResetAction = vi.fn()
    const baseProps = {
      item,
      groupTitle: 'Global',
      platform: 'win32' as const,
      clearOnly: false,
      warnings: [] as const,
      previousBindings: [] as const,
      recordingBindingIndex: null,
      onStartRecordingAt: vi.fn(),
      onAppendBinding: vi.fn(),
      onCancelRecording: vi.fn(),
      onCapture: vi.fn(),
      onClearError: vi.fn(),
      onRemoveBindingAt: vi.fn(),
      onResetAction,
      onDisableAction: vi.fn(),
      onEnableAction: vi.fn()
    }

    const { rerender } = render(
      <TooltipProvider delayDuration={0}>
        <ShortcutCommandBlock {...baseProps} effective={['Mod+Alt+Shift+C']} modified />
      </TooltipProvider>
    )

    const menuTrigger = screen.getByRole('button', {
      name: /Actions for Toggle agent dashboard/i
    })
    fireEvent.pointerDown(menuTrigger, { button: 0, ctrlKey: false })
    fireEvent.click(menuTrigger)

    const resetItem = await screen.findByRole('menuitem', { name: 'Reset to default' })
    fireEvent.click(resetItem)
    expect(onResetAction).toHaveBeenCalledTimes(1)

    // Default-bound reset clears modified while keeping a binding and the narrow menu mounted.
    rerender(
      <TooltipProvider delayDuration={0}>
        <ShortcutCommandBlock {...baseProps} effective={['Mod+K']} modified={false} />
      </TooltipProvider>
    )
    expect(
      screen.queryByRole('button', { name: /Actions for Toggle agent dashboard/i })
    ).not.toBeNull()

    // Focus moves to body, then menu later unmounts; disarmed fallback must not steal focus.
    if (document.activeElement instanceof HTMLElement) {
      document.activeElement.blur()
    }
    rerender(
      <TooltipProvider delayDuration={0}>
        <ShortcutCommandBlock {...baseProps} effective={[]} modified={false} />
      </TooltipProvider>
    )

    const addButton = screen.getByRole('button', {
      name: /Add shortcut for Toggle agent dashboard/i
    })
    expect(document.activeElement).not.toBe(addButton)
  })

  it('closes the narrow menu and focuses a visible wide control when row width crosses 416px', async () => {
    const observers = new Set<TestResizeObserver>()
    const originalResizeObserver = globalThis.ResizeObserver

    class TestResizeObserver implements ResizeObserver {
      private readonly callback: ResizeObserverCallback
      private observedTarget: Element | null = null
      constructor(callback: ResizeObserverCallback) {
        this.callback = callback
        observers.add(this)
      }
      observe(target: Element): void {
        this.observedTarget = target
      }
      unobserve(): void {}
      disconnect(): void {
        observers.delete(this)
      }
      emitWidth(width: number): void {
        const target = this.observedTarget ?? document.body
        const contentRect: DOMRectReadOnly = {
          x: 0,
          y: 0,
          width,
          height: 36,
          top: 0,
          right: width,
          bottom: 36,
          left: 0,
          toJSON: () => ({})
        }
        const entry: ResizeObserverEntry = {
          target,
          contentRect,
          borderBoxSize: [],
          contentBoxSize: [],
          devicePixelContentBoxSize: []
        }
        this.callback([entry], this)
      }
    }

    globalThis.ResizeObserver = TestResizeObserver
    try {
      renderDashboardBlock({
        clearOnly: false,
        modified: true,
        effective: ['Mod+Alt+Shift+C']
      })

      const menuTrigger = screen.getByRole('button', {
        name: /Actions for Toggle agent dashboard/i
      })
      fireEvent.pointerDown(menuTrigger, { button: 0, ctrlKey: false })
      fireEvent.click(menuTrigger)

      await screen.findByRole('menu')

      const emitWidth = (width: number): void => {
        for (const observer of observers) {
          observer.emitWidth(width)
        }
      }

      // Staying at <= 416px keeps the menu open so Escape still restores focus to the trigger.
      act(() => {
        emitWidth(400)
      })
      expect(screen.queryByRole('menu')).not.toBeNull()

      // Crossing > 416px closes the menu and moves focus to a visible wide row action button.
      act(() => {
        emitWidth(500)
      })

      await waitFor(() => {
        expect(screen.queryByRole('menu')).toBeNull()
        const wideAddButton = screen.getByRole('button', {
          name: /Add another shortcut for Toggle agent dashboard/i
        })
        expect(document.activeElement).toBe(wideAddButton)
        expect(document.activeElement).not.toBe(document.body)
        expect(document.activeElement).not.toBe(menuTrigger)
      })
    } finally {
      globalThis.ResizeObserver = originalResizeObserver
    }
  })
})
