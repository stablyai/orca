// @vitest-environment happy-dom
import { createElement, createRef } from 'react'
import { createRoot } from 'react-dom/client'
import { flushSync } from 'react-dom'
import { afterEach, expect, it } from 'vitest'
import { ContextualTourOverlaySurface } from '@/components/contextual-tours/ContextualTourOverlaySurface'
import { focusPanePreservingOverlays } from './pane-overlay-focus'
import { CONTEXTUAL_TOUR_IDS } from '#shared/feature-education/contextual-tours/contextual-tours'

const add = <K extends keyof HTMLElementTagNameMap>(tag: K, parent: Element = document.body) =>
  parent.appendChild(document.createElement(tag))

afterEach(() => document.body.replaceChildren())

// Regression: a terminal rebuilt beside a tip lost typed input without a word.
it.each(CONTEXTUAL_TOUR_IDS)('lets a terminal have the keyboard the %s tip does not hold', (id) => {
  const container = add('div')
  const input = add('textarea', container)
  const panelRef = createRef<HTMLElement>()
  const root = createRoot(add('div'))
  const ignore = (): void => {}
  flushSync(() =>
    root.render(
      createElement(ContextualTourOverlaySurface, {
        activeTourId: id,
        renderState: {
          rect: new DOMRect(),
          targetElement: container,
          title: 'Tip',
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
