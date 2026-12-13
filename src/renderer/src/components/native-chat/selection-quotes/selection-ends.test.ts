// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { isSameSelection, readSelectionEnds } from './selection-ends'

afterEach(() => {
  document.getSelection()?.removeAllRanges()
  document.body.replaceChildren()
})

// Chromium reports a selection inside an open shadow root as collapsed at its host, with the real
// range only through getComposedRanges (which happy-dom lacks).
function selectInsideShadow(host: HTMLElement, start: number, end: number): void {
  const selection = document.getSelection()
  const row = host.shadowRoot?.firstChild
  if (!selection || !row) {
    throw new Error('missing selection or row')
  }
  selection.collapse(document.body, [...document.body.childNodes].indexOf(host))
  const composed = document.createRange()
  composed.setStart(row, start)
  composed.setEnd(row, end)
  Object.defineProperty(selection, 'getComposedRanges', {
    configurable: true,
    value: () => [composed]
  })
}

it('tells two selections in one diff card apart, though the document shows both at the host', () => {
  const host = document.createElement('div')
  host.attachShadow({ mode: 'open' }).append(document.createTextNode('const answer = 42'))
  document.body.append(document.createElement('p'), host)

  selectInsideShadow(host, 0, 5)
  const first = readSelectionEnds()
  selectInsideShadow(host, 6, 12)

  expect(isSameSelection(first, readSelectionEnds())).toBe(false)
})
