// @vitest-environment happy-dom
import { createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { expect, it } from 'vitest'
import { ContextualTourOverlaySurface } from '@/components/contextual-tours/ContextualTourOverlaySurface'
import { focusPanePreservingOverlays } from './pane-overlay-focus'

// Regression: keystrokes were silently lost when a terminal was rebuilt beside the split tip.
it('gives a rebuilt terminal the keyboard unless focus is inside the split tip', () => {
  const container = document.body.appendChild(document.createElement('div'))
  const input = container.appendChild(document.createElement('textarea'))
  const panelRef = createRef<HTMLElement>()
  const root = createRoot(document.body.appendChild(document.createElement('div')))
  const ignore = (): void => {}
  flushSync(() =>
    root.render(
      createElement(ContextualTourOverlaySurface, {
        activeTourId: 'workspace-agent-sessions',
        renderState: {
          rect: new DOMRect(),
          targetElement: container,
          title: 'Split a terminal pane',
          body: '',
          progress: { current: 1, total: 1 },
          isFirstStep: true,
          isLastStep: true,
          panelHost: null
        },
        panelRef,
        panelHost: null,
        onSkip: ignore,
        onBack: ignore,
        onNext: ignore,
        onStepAction: ignore,
        onOverlayKeyDownCapture: ignore
      })
    )
  )
  const tip = panelRef.current!
  tip.style.visibility = 'visible'
  const pane = { container, terminal: { focus: () => input.focus() } }

  focusPanePreservingOverlays(pane)
  expect(document.activeElement).toBe(input)

  const button = tip.querySelector('button')!
  button.focus()
  focusPanePreservingOverlays(pane)
  expect(document.activeElement).toBe(button)
  root.unmount()
})
