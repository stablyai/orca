import { describe, expect, it } from 'vitest'
import { parseBrowserPopupWindowFeatures } from './browser-popup-window-features'

describe('parseBrowserPopupWindowFeatures', () => {
  it('matches Blink ParseWindowFeatures rules for noopener, noreferrer, and geometry', () => {
    const cases = [
      ['', { noopener: false, noreferrer: false }],
      ['noopener', { noopener: true, noreferrer: false }],
      ['noreferrer', { noopener: true, noreferrer: true }],
      [
        'width=500,height=600,left=10,top=20,noopener',
        { noopener: true, noreferrer: false, width: 500, height: 600, x: 10, y: 20 }
      ],
      [
        'NOOPENER=yes innerWidth=480 innerHeight=320',
        { noopener: true, noreferrer: false, width: 480, height: 320 }
      ],
      ['noopener=0', { noopener: false, noreferrer: false }],
      ['noopener=no', { noopener: false, noreferrer: false }],
      ['noopener=99999999999', { noopener: false, noreferrer: false }],
      ['noopener,noopener=0', { noopener: false, noreferrer: false }],
      ['noreferrer,noopener=0', { noopener: true, noreferrer: true }],
      ['width=400,height=300', { noopener: false, noreferrer: false, width: 400, height: 300 }]
    ] as const
    for (const [features, expected] of cases) {
      expect(parseBrowserPopupWindowFeatures(features)).toEqual(expected)
    }
  })
})
