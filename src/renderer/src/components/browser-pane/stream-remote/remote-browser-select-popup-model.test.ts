// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest'
import {
  REMOTE_OPEN_SELECT_POPUP_EXPRESSION,
  readRemoteSelectPopupResult
} from './remote-browser-select-popup-model'

afterEach(() => {
  document.body.innerHTML = ''
})

function evalOpenSelectPopup(select: HTMLSelectElement): string {
  Object.defineProperty(select, 'matches', { value: () => true, configurable: true })
  for (const option of select.options) {
    Object.defineProperty(option, 'label', { value: option.textContent ?? '', configurable: true })
  }
  select.focus()
  const raw: unknown = new Function(`return ${REMOTE_OPEN_SELECT_POPUP_EXPRESSION}`)()
  if (typeof raw !== 'string') {
    throw new Error('expected REMOTE_OPEN_SELECT_POPUP_EXPRESSION to return JSON')
  }
  return raw
}

function readOpenSelectLabel(select: HTMLSelectElement): string | undefined {
  const popup = readRemoteSelectPopupResult({ result: evalOpenSelectPopup(select) })?.popup
  if (!popup) {
    throw new Error('expected an open select popup')
  }
  return popup.label
}

function getSelect(root: ParentNode, id: string): HTMLSelectElement {
  const el = root.querySelector(`#${id}`)
  if (!(el instanceof HTMLSelectElement)) {
    throw new Error(`missing select #${id}`)
  }
  return el
}

describe('remote browser select popup accessible name', () => {
  it('excludes wrapped select option text and hidden descendants from <label>', () => {
    document.body.innerHTML =
      '<label>Window <span aria-hidden="true">*</span><span style="display:none">err</span><span style="content-visibility:hidden">loading</span><b>size</b> <select id="s"><option>Small</option><option>Large</option></select></label>'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBe('Window size')
  })

  it('resolves aria-labelledby in ID order, including hidden targets, shadow roots, embedded controls, title fallback, and self-references', () => {
    document.body.innerHTML =
      '<span id="b" hidden>size</span><span id="a" style="visibility:hidden"><span>Window</span></span><select id="s" aria-labelledby="a b" aria-label="ignored"><option>A</option></select>'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBe('Window size')

    document.body.innerHTML =
      '<span id="p">Window</span><label for="s">size</label><select id="s" aria-labelledby="p s"><option>Small</option></select>'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBe('Window size')

    document.body.innerHTML =
      '<span id="l">Repeat <input aria-label="count" value="5"> on <input type="number" value="1" aria-valuetext="Monday"></span><select id="s" aria-labelledby="l"><option>A</option></select>'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBe('Repeat 5 on Monday')

    document.body.innerHTML =
      '<span id="t"><span title="Country"></span></span><select id="s" aria-labelledby="t"><option>US</option></select>'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBe('Country')

    document.body.innerHTML =
      '<span id="sh"></span><select id="s" aria-labelledby="sh"><option>Dark</option></select>'
    const shadowTarget = document.getElementById('sh')!.attachShadow({ mode: 'open' })
    shadowTarget.textContent = 'Shadow label'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBe('Shadow label')

    document.body.innerHTML = '<div id="host"></div>'
    const host = document.getElementById('host')!
    const shadow = host.attachShadow({ mode: 'open' })
    shadow.innerHTML =
      '<span id="lbl">Shadow theme</span><select id="s" aria-labelledby="lbl"><option>Dark</option></select>'
    expect(readOpenSelectLabel(getSelect(shadow, 's'))).toBe('Shadow theme')
  })

  it('falls through blank or unresolved candidates to aria-label, <label>, then title, and omits unnamed labels', () => {
    document.body.innerHTML =
      '<select id="s" aria-labelledby="missing1 missing2" aria-label="   " title="  Sort  order "><option>A</option></select>'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBe('Sort order')

    document.body.innerHTML =
      '<div style="display:none"><label for="s">Hidden</label></div><select id="s" title="Visible fallback"><option>A</option></select>'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBe('Visible fallback')

    document.body.innerHTML = '<select id="s"><option>Small</option></select>'
    expect(readOpenSelectLabel(getSelect(document, 's'))).toBeUndefined()
  })

  it('caps oversized names on both page and renderer sides without splitting a UTF-16 surrogate pair', () => {
    const oversized = `${'a'.repeat(499)}🚀tail`
    document.body.innerHTML = '<select id="s"><option>A</option></select>'
    const select = getSelect(document, 's')
    select.setAttribute('aria-label', oversized)
    expect(JSON.parse(evalOpenSelectPopup(select))).toMatchObject({
      popup: { label: 'a'.repeat(499) }
    })

    const forged = readRemoteSelectPopupResult({
      result: JSON.stringify({
        selectFocused: true,
        popup: {
          rect: { x: 0, y: 0, width: 100, height: 24 },
          label: `  ${oversized}  `,
          selectedIndex: 0,
          optionCount: 1,
          options: [{ label: 'Small', disabled: false, hidden: false, group: null }]
        }
      })
    })
    expect(forged?.popup?.label).toBe('a'.repeat(499))
  })
})
