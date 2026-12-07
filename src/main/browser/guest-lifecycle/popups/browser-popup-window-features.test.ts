import { describe, expect, it } from 'vitest'
import { parseBrowserPopupWindowFeatures as parse } from './browser-popup-window-features'

describe('parseBrowserPopupWindowFeatures', () => {
  it('matches Blink ParseWindowFeatures rules for noopener, noreferrer, and geometry', () => {
    const f = (n: boolean, r: boolean, rest = {}) => ({ noopener: n, noreferrer: r, ...rest })
    const rows = [
      ['', f(false, false)],
      ['noopener', f(true, false)],
      ['noreferrer', f(true, true)],
      [
        'width=500,height=600,left=10,top=20,noopener',
        f(true, false, { width: 500, height: 600, x: 10, y: 20 })
      ],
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
})
