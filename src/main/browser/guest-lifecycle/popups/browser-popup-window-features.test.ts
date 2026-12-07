import { describe, expect, it } from 'vitest'
import {
  buildPopupInitialLoadOptions,
  parseBrowserPopupWindowFeatures
} from './browser-popup-window-features'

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
      ['noopener,noopener=0', { noopener: false, noreferrer: false }],
      ['noreferrer,noopener=0', { noopener: true, noreferrer: true }],
      ['width=400,height=300', { noopener: false, noreferrer: false, width: 400, height: 300 }]
    ] as const
    for (const [features, expected] of cases) {
      expect(parseBrowserPopupWindowFeatures(features)).toEqual(expected)
    }
  })
})

describe('buildPopupInitialLoadOptions', () => {
  it('handles referrer suppression, empty POST bodies, and Content-Type header sanitization', () => {
    const referrer: Electron.Referrer = {
      url: 'https://app.example.test/page',
      policy: 'strict-origin-when-cross-origin'
    }
    expect(buildPopupInitialLoadOptions({ referrer })).toEqual({ httpReferrer: referrer })
    expect(buildPopupInitialLoadOptions({ referrer, suppressReferrer: true })).toBeUndefined()
    expect(
      buildPopupInitialLoadOptions({
        referrer,
        postBody: { contentType: 'application/x-www-form-urlencoded', data: [] }
      })
    ).toEqual({
      httpReferrer: referrer,
      postData: [{ type: 'rawData', bytes: Buffer.alloc(0) }],
      extraHeaders: 'Content-Type: application/x-www-form-urlencoded'
    })
    expect(
      buildPopupInitialLoadOptions({
        referrer,
        suppressReferrer: true,
        postBody: {
          contentType: 'multipart/form-data\r\nX-Injected: bad',
          boundary: '----Boundary123\nEvil: 1',
          data: [{ type: 'rawData', bytes: Buffer.from('payload') }]
        }
      })
    ).toEqual({
      postData: [{ type: 'rawData', bytes: Buffer.from('payload') }],
      extraHeaders:
        'Content-Type: multipart/form-dataX-Injected: bad; boundary=----Boundary123Evil: 1'
    })
  })
})
