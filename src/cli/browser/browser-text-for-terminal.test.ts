import { afterEach, describe, expect, it, vi } from 'vitest'
import { readNetworkEntries } from './browser-older-host-replies'
import { printBrowserResult } from './browser-result-output'
import { browserTextForTerminal } from './browser-text-for-terminal'

const CLEAR = '\u001b[2J'
const CLIPBOARD = '\u001b]52;c;aGk=\u0007'
const TOKEN_URL = 'https://kagi.com/search?token=secret&q=cats'

describe('browser text for the terminal', () => {
  afterEach(() => vi.restoreAllMocks())

  it('drops terminal controls and keeps other text as it is', () => {
    expect(browserTextForTerminal(`a${CLEAR}b${CLIPBOARD}c\u009b31m\u0008d\rfake`)).toBe(
      'abcd\nfake'
    )
    // Left open, a control string would swallow the lines up to its end.
    expect(browserTextForTerminal('a\u001b]0;b\npage: 1\nc\u0007')).toBe('a0;b\npage: 1\nc')
    const ordinary = 'tab\t\r\nline  \n\n\u{1f469}\u200d\u{1f4bb} \u05e9\u05dc\u05d5\u05dd \u6f22'
    expect(browserTextForTerminal(ordinary)).toBe(ordinary)
  })

  it.each([
    [`went to (${TOKEN_URL}&a=it's).`, `went to (https://kagi.com/search?q=cats&a=it's).`],
    [
      '{"url":"https://kagi.com/search?q=dogs&token=secret"}',
      '{"url":"https://kagi.com/search?q=dogs"}'
    ],
    // JSON kept as a string and printed as JSON again.
    [
      String.raw`"{\"u\":\"https:\\/\\/kagi.com\\/search?q=a\\u0026token=secret\"}"`,
      String.raw`"{\"u\":\"https://kagi.com/search?q=a\"}"`
    ],
    // Inside the query of a Kagi URL the token is Kagi's; the next URL of a list has its own.
    [
      'https://kagi.com/search?q=https://example.com/?x=1&token=secret',
      'https://kagi.com/search?q=https://example.com/?x=1'
    ],
    [
      'https://kagi.com/search?q=cats&token=secret,https://example.com/?x=1&token=keep',
      'https://kagi.com/search?q=cats,https://example.com/?x=1&token=keep'
    ],
    // Inside another site's query a Kagi URL ends at the next `&`.
    [
      'https://example.org/go?next=https://kagi.com/search?token=secret&token=keep',
      'https://example.org/go?next=https://kagi.com/search&token=keep'
    ]
  ])('drops only the Kagi token from %s', (text, printed) => {
    expect(browserTextForTerminal(text)).toBe(printed)
  })

  it('covers the lines printed after an action, and leaves --json as sent', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const effects = { settled: true, page: 'unchanged', url: TOKEN_URL, title: `T${CLEAR}` }
    const response = { id: '1', ok: true, result: { effects }, _meta: { runtimeId: 'r' } } as const
    printBrowserResult(response, false, () => `Clicked${CLEAR}`)
    printBrowserResult(response, true, () => '')
    expect(log.mock.calls).toEqual([
      ['Clicked\nNow at https://kagi.com/search?q=cats — T\n(no changes)'],
      [JSON.stringify(response, null, 2)]
    ])
  })

  it('keeps JSON valid when a value holds a control character', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const result = '{"label":"A\u009b"}'
    printBrowserResult({ id: '1', ok: true, result, _meta: { runtimeId: 'r' } }, false, String)
    expect(log.mock.calls).toEqual([[String.raw`{"label":"A\u009b"}`]])
  })

  it('finds the token in URLs that older hosts send with line breaks', () => {
    const url = `https://ka${CLEAR}gi\n.com/search?q=cats&token=secret`
    const [entry] = readNetworkEntries({ requests: [{ url, method: 'GET' }] }, undefined)
    expect(browserTextForTerminal(entry!.url)).toBe('https://kagi.com/search?q=cats')
  })
})
