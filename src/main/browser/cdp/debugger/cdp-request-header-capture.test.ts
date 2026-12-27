import { describe, expect, it } from 'vitest'
import { toBrowserNetworkLogResult } from '#shared/browser/automation/agent-browser-output'
import { toBrowserNetworkLogWithRequestHeaders } from '../../agent-browser/observation/network-log-request-headers'
import { CdpRequestHeaderCapture } from './cdp-request-header-capture'

const willBeSent = (requestId: string, url: string, extra: Record<string, unknown> = {}) =>
  ['Network.requestWillBeSent', { requestId, request: { url }, ...extra }] as const
const extraInfo = (requestId: string, headers: Record<string, string>) =>
  ['Network.requestWillBeSentExtraInfo', { requestId, headers }] as const

function sentHeaders(
  events: (readonly [string, Record<string, unknown>])[],
  rows: [requestId: string, url: string][]
): (Record<string, string> | undefined)[] {
  const capture = new CdpRequestHeaderCapture()
  for (const [method, params] of events) {
    capture.observe(method, params)
  }
  const lookup = capture.createLookup()
  return rows.map(([requestId, url]) => lookup(requestId, url))
}

describe('CdpRequestHeaderCapture', () => {
  it('pairs network headers with their request in either event order', () => {
    const expected = [{ Accept: 'a', Cookie: '[masked, 3 chars]' }]
    const row: [string, string][] = [['1', 'https://a.test/']]

    expect(
      sentHeaders(
        [willBeSent('1', 'https://a.test/'), extraInfo('1', { Accept: 'a', Cookie: 'c=1' })],
        row
      )
    ).toEqual(expected)
    expect(
      sentHeaders(
        [extraInfo('1', { Accept: 'a', Cookie: 'c=1' }), willBeSent('1', 'https://a.test/')],
        row
      )
    ).toEqual(expected)
  })

  it('gives each redirect hop its own headers, also when both arrive before the requests', () => {
    const rows: [string, string][] = [
      ['1', 'https://a.test/'],
      ['1', 'https://b.test/']
    ]
    const expected = [{ Host: 'a.test' }, { Host: 'b.test' }]

    expect(
      sentHeaders(
        [
          willBeSent('1', 'https://a.test/'),
          extraInfo('1', { Host: 'a.test' }),
          willBeSent('1', 'https://b.test/', { redirectHasExtraInfo: true }),
          extraInfo('1', { Host: 'b.test' })
        ],
        rows
      )
    ).toEqual(expected)
    expect(
      sentHeaders(
        [
          extraInfo('1', { Host: 'a.test' }),
          extraInfo('1', { Host: 'b.test' }),
          willBeSent('1', 'https://a.test/'),
          willBeSent('1', 'https://b.test/', { redirectHasExtraInfo: true })
        ],
        rows
      )
    ).toEqual(expected)
  })

  it('does not give a cached redirect the next hop’s headers', () => {
    expect(
      sentHeaders(
        [
          willBeSent('1', 'https://a.test/'),
          extraInfo('1', { Host: 'b.test' }),
          willBeSent('1', 'https://b.test/', { redirectHasExtraInfo: false })
        ],
        [
          ['1', 'https://a.test/'],
          ['1', 'https://b.test/']
        ]
      )
    ).toEqual([undefined, { Host: 'b.test' }])
  })

  describe('reports nothing for a chain whose pairing is uncertain', () => {
    const rows: [string, string][] = [
      ['1', 'https://a.test/'],
      ['1', 'https://b.test/'],
      ['1', 'https://c.test/']
    ]
    const none = [undefined, undefined, undefined]

    it('a cached redirect found after two early header events', () => {
      expect(
        sentHeaders(
          [
            willBeSent('1', 'https://a.test/'),
            extraInfo('1', { Host: 'b.test' }),
            extraInfo('1', { Host: 'c.test' }),
            willBeSent('1', 'https://b.test/', { redirectHasExtraInfo: false }),
            willBeSent('1', 'https://c.test/', { redirectHasExtraInfo: true })
          ],
          rows
        )
      ).toEqual(none)
    })

    it('capture began after the first hop’s request event', () => {
      expect(
        sentHeaders(
          [
            extraInfo('1', { Host: 'a.test' }),
            willBeSent('1', 'https://b.test/', {
              redirectResponse: {},
              redirectHasExtraInfo: true
            }),
            extraInfo('1', { Host: 'b.test' })
          ],
          rows
        )
      ).toEqual(none)
    })

    it('headers sent again with no request event to pair them with', () => {
      expect(
        sentHeaders(
          [
            willBeSent('1', 'https://a.test/'),
            extraInfo('1', { Host: 'a.test' }),
            extraInfo('1', { Host: 'a.test', Authorization: 'x' })
          ],
          rows
        )
      ).toEqual(none)
    })

    it('the same URL twice in one chain', () => {
      expect(
        sentHeaders(
          [
            willBeSent('1', 'https://a.test/'),
            extraInfo('1', { Host: 'a.test' }),
            willBeSent('1', 'https://b.test/', {
              redirectResponse: {},
              redirectHasExtraInfo: true
            }),
            extraInfo('1', { Host: 'b.test' }),
            willBeSent('1', 'https://a.test/', {
              redirectResponse: {},
              redirectHasExtraInfo: true
            }),
            extraInfo('1', { Host: 'a.test', Cookie: 'c=1' })
          ],
          [['1', 'https://a.test/']]
        )
      ).toEqual([undefined])
    })
  })

  it('reports nothing for a request without network headers', () => {
    expect(sentHeaders([willBeSent('1', 'https://a.test/')], [['1', 'https://a.test/']])).toEqual([
      undefined
    ])
  })

  it('keeps to its limit when the oldest request redirects', () => {
    const capture = new CdpRequestHeaderCapture()
    for (const [method, params] of [
      willBeSent('0', 'a'),
      willBeSent('1', 'u'),
      extraInfo('1', { Host: 'u' }),
      ...Array.from({ length: 998 }, (_, i) => willBeSent(String(i + 2), 'u')),
      willBeSent('0', 'b', { redirectResponse: {} })
    ]) {
      capture.observe(method, params)
    }

    expect(capture.createLookup()('1', 'u')).toBeUndefined()
  })

  it('forgets the oldest requests past its limit', () => {
    const events = Array.from({ length: 1001 }, (_, i) => [
      willBeSent(String(i), 'u'),
      extraInfo(String(i), { Host: 'a.test' })
    ]).flat()

    expect(
      sentHeaders(events, [
        ['0', 'u'],
        ['1000', 'u']
      ])
    ).toEqual([undefined, { Host: 'a.test' }])
  })
})

describe('toBrowserNetworkLogWithRequestHeaders', () => {
  const requests = [
    {
      requestId: '1',
      url: 'https://a.test/',
      method: 'GET',
      status: 200,
      headers: { Authorization: 'SECRET' }
    },
    { requestId: '2', url: 'https://b.test/', method: 'GET', headers: { 'X-Token': 'SECRET' } },
    { requestId: '3', url: 'https://c.test/', method: 'GET' }
  ]

  it('leaves headers out unless asked, and never passes a raw value on', () => {
    expect(toBrowserNetworkLogResult({ requests }, undefined).entries[0]).toEqual({
      url: 'https://a.test/',
      method: 'GET',
      status: 200,
      mimeType: undefined,
      timestamp: undefined
    })

    const capture = new CdpRequestHeaderCapture()
    capture.observe(...willBeSent('1', 'https://a.test/'))
    capture.observe(...extraInfo('1', { Authorization: 'SECRET', Cookie: 'SECRET' }))
    const { entries } = toBrowserNetworkLogWithRequestHeaders({ requests }, undefined, capture)

    expect(JSON.stringify(entries)).not.toContain('SECRET')
    expect(entries.map((e) => [e.requestHeaders, e.requestHeadersComplete])).toEqual([
      [{ Authorization: '[masked, 6 chars]', Cookie: '[masked, 6 chars]' }, true],
      [{ 'X-Token': '[masked, 6 chars]' }, false],
      [undefined, undefined]
    ])
  })

  it('gives each row its own headers when a limit drops older rows', () => {
    const { entries, truncated } = toBrowserNetworkLogWithRequestHeaders(
      { requests },
      2,
      new CdpRequestHeaderCapture()
    )

    expect(truncated).toBe(true)
    expect(entries.map((e) => [e.url, e.requestHeaders])).toEqual([
      ['https://b.test/', { 'X-Token': '[masked, 6 chars]' }],
      ['https://c.test/', undefined]
    ])
  })

  it('does not call a list complete before the request has a response status', () => {
    // A cached redirect's row can briefly hold the next hop's headers; its status settles that.
    const capture = new CdpRequestHeaderCapture()
    capture.observe(...willBeSent('1', 'https://a.test/'))
    capture.observe(...extraInfo('1', { Host: 'b.test' }))
    const pending = { requests: [{ requestId: '1', url: 'https://a.test/', method: 'GET' }] }

    expect(
      toBrowserNetworkLogWithRequestHeaders(pending, undefined, capture).entries[0]
        .requestHeadersComplete
    ).toBe(false)
  })

  it('does not call a list cut at the header cap complete', () => {
    const headers = Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`X-H-${i}`, 'v']))
    const capture = new CdpRequestHeaderCapture()
    capture.observe(...willBeSent('1', 'https://a.test/'))
    capture.observe(...extraInfo('1', headers))
    const [entry] = toBrowserNetworkLogWithRequestHeaders({ requests }, undefined, capture).entries

    expect(entry.requestHeaders).not.toHaveProperty('X-H-100')
    expect(entry.requestHeadersComplete).toBe(false)
  })
})
