// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { TooltipProvider } from '@/components/ui/tooltip'
import {
  BrowserAnnotateToolButton,
  type BrowserChromeElementTools
} from './browser-annotate-tool-button'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

function setClickTool(tool: unknown): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the button reads only this setting.
  useAppStore.setState({ settings: { browserAnnotateButtonTool: tool } as never })
}

function renderButton(activeIntent: BrowserChromeElementTools['activeIntent'] = null) {
  const onStartIntent = vi.fn()
  render(
    <TooltipProvider>
      <BrowserAnnotateToolButton
        tools={{
          activeIntent,
          onStartIntent,
          disabled: false,
          grabShortcutLabel: 'G',
          annotateShortcutLabel: 'A',
          annotationCount: 0
        }}
        markup={{ active: false, disabled: false, onToggle: vi.fn(), canShowDiscoveryHint: false }}
        showTourAnchors={false}
      />
    </TooltipProvider>
  )
  fireEvent.click(screen.getByRole('button', { name: 'Annotate, grab or draw' }))
  return onStartIntent
}

it('starts Grab on click by default', () => {
  setClickTool(undefined)
  expect(renderButton()).toHaveBeenCalledWith('copy')
})

it('starts Annotate on click when Settings chose Annotate', () => {
  setClickTool('annotate')
  expect(renderButton()).toHaveBeenCalledWith('annotate')
})

it('falls back to Grab for an unknown saved value', () => {
  setClickTool('draw')
  expect(renderButton()).toHaveBeenCalledWith('copy')
})

it('still stops the armed tool on click, whatever the setting', () => {
  setClickTool('annotate')
  expect(renderButton('copy')).toHaveBeenCalledWith('copy')
})
