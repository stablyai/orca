// @vitest-environment happy-dom

import { cleanup, render } from '@testing-library/react'
import { useRef } from 'react'
import { afterEach, describe, expect, it } from 'vitest'
import { useArtifactsFocusFallback } from './use-artifacts-focus-fallback'

function Page({ withFilter }: { withFilter: boolean }): React.JSX.Element {
  const filterRef = useRef<HTMLButtonElement>(null)
  useArtifactsFocusFallback(filterRef, 'page-title')
  return (
    <main>
      <h1 id="page-title" tabIndex={-1}>
        Artifacts
      </h1>
      {withFilter ? <button ref={filterRef}>Filter</button> : null}
    </main>
  )
}

const nextFrame = (): Promise<void> =>
  new Promise((resolve) => requestAnimationFrame(() => setTimeout(resolve, 0)))

/** Focuses a control outside React, then removes it the way Chromium does: focusout first, while connected. */
function removeFocused(control: HTMLElement): void {
  control.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
  control.remove()
  control.blur()
}

/** A focused control inside the page (default) or elsewhere in the shell, such as the sidebar. */
function focusedControl(where: 'page' | 'shell' = 'page'): HTMLButtonElement {
  const control = document.createElement('button')
  control.textContent = 'Delete'
  const parent = where === 'page' ? document.querySelector('main') : document.body
  parent?.append(control)
  control.focus()
  return control
}

afterEach(() => cleanup())

describe('useArtifactsFocusFallback', () => {
  it('moves focus to the filter button when the focused control is removed', async () => {
    const { getByText } = render(<Page withFilter />)
    removeFocused(focusedControl())
    await nextFrame()
    expect(document.activeElement).toBe(getByText('Filter'))
  })

  it('falls back to the page title when the list (and its filter button) is gone', async () => {
    const { getByText } = render(<Page withFilter={false} />)
    removeFocused(focusedControl())
    await nextFrame()
    expect(document.activeElement).toBe(getByText('Artifacts'))
  })

  it('leaves focus alone when the control is still mounted (the user moved focus away)', async () => {
    render(<Page withFilter />)
    const control = focusedControl()
    control.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    control.blur()
    await nextFrame()
    expect(document.activeElement).toBe(document.body)
    control.remove()
  })

  it('leaves focus lost elsewhere in the shell (such as the sidebar) to that surface', async () => {
    render(<Page withFilter />)
    removeFocused(focusedControl('shell'))
    await nextFrame()
    expect(document.activeElement).toBe(document.body)
  })

  it('catches focus lost from the portaled detail drawer when it closes after its own delete', async () => {
    const { getByText } = render(<Page withFilter />)
    const drawer = document.createElement('div')
    drawer.setAttribute('role', 'dialog')
    document.body.append(drawer)
    const control = document.createElement('button')
    drawer.append(control)
    control.focus()
    control.dispatchEvent(new FocusEvent('focusout', { bubbles: true, relatedTarget: null }))
    drawer.remove()
    control.blur()
    await nextFrame()
    expect(document.activeElement).toBe(getByText('Filter'))
  })
})
