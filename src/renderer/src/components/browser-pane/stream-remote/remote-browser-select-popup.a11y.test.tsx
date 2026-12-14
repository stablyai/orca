// @vitest-environment happy-dom

import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import {
  REMOTE_OPEN_SELECT_POPUP_EXPRESSION,
  readRemoteSelectPopupResult
} from './remote-browser-select-popup-model'
import { RemoteBrowserSelectPopup } from './RemoteBrowserSelectPopup'

afterEach(() => {
  cleanup()
  document.body.innerHTML = ''
})

function requireSelect(id: string): HTMLSelectElement {
  const element = document.getElementById(id)
  if (!(element instanceof HTMLSelectElement)) {
    throw new Error(`missing select #${id}`)
  }
  return element
}

function openSelectLabel(select: HTMLSelectElement): string | undefined {
  Object.defineProperty(select, 'matches', { value: () => true })
  for (const option of select.options) {
    Object.defineProperty(option, 'label', { value: option.textContent })
  }
  select.focus()
  const raw: unknown = new Function(`return ${REMOTE_OPEN_SELECT_POPUP_EXPRESSION}`)()
  if (typeof raw !== 'string') {
    throw new Error('expected the select popup expression to return JSON')
  }
  return readRemoteSelectPopupResult({ result: raw })?.popup?.label
}

describe('remote browser select popup', () => {
  it('carries the page select label to the drawn option list', () => {
    document.body.innerHTML =
      '<label for="size">Window size</label><select id="size"><option label="Small">Small</option><option label="Large">Large</option></select>'
    expect(openSelectLabel(requireSelect('size'))).toBe('Window size')
  })

  it('resolves an aria-labelledby page select name', () => {
    document.body.innerHTML =
      '<span id="color-label">Color</span><select id="color" aria-labelledby="color-label"><option label="Red">Red</option></select>'
    expect(openSelectLabel(requireSelect('color'))).toBe('Color')
  })

  it('names the drawn option listbox for screen readers', () => {
    render(
      <RemoteBrowserSelectPopup
        popup={{
          label: 'Window size',
          rect: { x: 0, y: 0, width: 120, height: 24 },
          selectedIndex: 0,
          optionCount: 2,
          options: [
            { label: 'Small', disabled: false, hidden: false, group: null },
            { label: 'Large', disabled: false, hidden: false, group: null }
          ],
          clientRect: { left: 0, top: 0, width: 120, height: 24 },
          target: { kind: 'environment', environmentId: 'env-1' },
          pageId: 'page-1',
          operationToken: {
            tabId: 'tab-1',
            environmentId: 'env-1',
            remotePageId: 'page-1',
            generation: 1
          }
        }}
        onChoose={() => {}}
        onDismiss={() => {}}
        onReturnFocus={() => {}}
      />
    )

    expect(screen.getByRole('listbox', { name: 'Window size' })).toBeTruthy()
  })
})
