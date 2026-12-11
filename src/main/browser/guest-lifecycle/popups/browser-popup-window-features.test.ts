import { describe, expect, it } from 'vitest'
import {
  hasExplicitBrowserPopupWindowFeatures as isExplicitPopup,
  parseBrowserPopupWindowFeatures as parse
} from './browser-popup-window-features'

describe('parseBrowserPopupWindowFeatures', () => {
  it('matches Blink ParseWindowFeatures rules for noopener, noreferrer, and geometry', () => {
    const f = (n: boolean, r: boolean, rest = {}) => ({ noopener: n, noreferrer: r, ...rest })
    const geom = { width: 500, height: 600, x: 10, y: 20 }
    const rows = [
      ['', f(false, false)],
      ['noopener', f(true, false)],
      ['noreferrer', f(true, true)],
      ['width=500,height=600,left=10,top=20,noopener', f(true, false, geom)],
      ['NOOPENER=yes innerWidth=480 innerHeight=320', f(true, false, { width: 480, height: 320 })],
      ['noopener=0', f(false, false)],
      ['noopener=no', f(false, false)],
      ['noopener=99999999999', f(false, false)],
      ['noopener,noopener=0', f(false, false)],
      ['noreferrer,noopener=0', f(true, true)],
      ['width=400,height=300', f(false, false, { width: 400, height: 300 })]
    ] as const
    rows.forEach(([raw, exp]) => expect(parse(raw)).toEqual(exp))
  })

  it('matches HTML popup-feature rules without treating noopener or popup=0 as explicit popups', () => {
    const rows: [string | undefined, boolean][] = [
      [undefined, false],
      ['', false],
      ['noopener', false],
      ['noreferrer,noopener', false],
      ['popup=0,noopener', false],
      ['popup=false,width=500', false],
      ['location=yes,toolbar=yes,menubar=yes,resizable=yes,scrollbars=yes,status=yes', false],
      ['popup', true],
      ['popup=yes,noopener', true],
      ['width=500,height=600,noopener', true],
      ['left=10', true],
      ['toolbar=no,noopener', true],
      ['menubar=no', true],
      ['scrollbars=yes', true]
    ]
    rows.forEach(([raw, exp]) => expect(isExplicitPopup(raw), String(raw)).toBe(exp))
  })
})
