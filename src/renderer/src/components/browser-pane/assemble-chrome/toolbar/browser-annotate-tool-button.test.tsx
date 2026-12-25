// @vitest-environment happy-dom
import { cleanup, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  BrowserAnnotateToolButton,
  type BrowserChromeElementTools
} from './browser-annotate-tool-button'

afterEach(() => {
  cleanup()
})

function renderButton(overrides: Partial<BrowserChromeElementTools> = {}, markupActive = false) {
  const tools: BrowserChromeElementTools = {
    activeIntent: null,
    onStartIntent: vi.fn(),
    disabled: false,
    grabShortcutLabel: '⌘C',
    annotateShortcutLabel: '⇧⌘C',
    annotationCount: 0,
    ...overrides
  }
  return render(
    <TooltipProvider delayDuration={0}>
      <BrowserAnnotateToolButton
        tools={tools}
        markup={{
          active: markupActive,
          disabled: false,
          onToggle: vi.fn(),
          canShowDiscoveryHint: false
        }}
        showTourAnchors={false}
      />
    </TooltipProvider>
  )
}

describe('BrowserAnnotateToolButton tooltip', () => {
  it('shows the grab shortcut even when annotateShortcutLabel is omitted or unbound', async () => {
    const user = userEvent.setup()
    renderButton({ grabShortcutLabel: '⌘C', annotateShortcutLabel: undefined })

    await user.hover(screen.getByRole('button', { name: 'Annotate, grab or draw' }))

    await waitFor(() =>
      expect(screen.getByRole('tooltip').textContent).toBe('Annotate, grab or draw (⌘C)')
    )
  })

  it('shows platform or rebound grab shortcuts and omits parens when unbound', async () => {
    const user = userEvent.setup()
    const { rerender } = renderButton({ grabShortcutLabel: 'Ctrl+C', annotateShortcutLabel: '' })

    await user.hover(screen.getByRole('button', { name: 'Annotate, grab or draw' }))
    await waitFor(() =>
      expect(screen.getByRole('tooltip').textContent).toBe('Annotate, grab or draw (Ctrl+C)')
    )

    rerender(
      <TooltipProvider delayDuration={0}>
        <BrowserAnnotateToolButton
          tools={{
            activeIntent: null,
            onStartIntent: vi.fn(),
            disabled: false,
            grabShortcutLabel: '',
            annotationCount: 0
          }}
          markup={{
            active: false,
            disabled: false,
            onToggle: vi.fn(),
            canShowDiscoveryHint: false
          }}
          showTourAnchors={false}
        />
      </TooltipProvider>
    )
    await waitFor(() =>
      expect(screen.getByRole('tooltip').textContent).toBe('Annotate, grab or draw')
    )
  })

  it('shows Done (Esc) while active', async () => {
    const user = userEvent.setup()
    renderButton({ activeIntent: 'copy' })

    await user.hover(screen.getByRole('button', { name: 'Annotate, grab or draw' }))

    await waitFor(() => expect(screen.getByRole('tooltip').textContent).toBe('Done (Esc)'))
  })
})
