import { afterEach, describe, expect, it, vi } from 'vitest'
import { printBrowserResult } from './browser-result-output'
import { browserTextForTerminal } from './browser-text-for-terminal'

const CLEAR = '\u001b[2J'
const CLIPBOARD = '\u001b]52;c;aGk=\u0007'
const URL_AS_SENT = 'https://kagi.com/search?token=t&q=%FF'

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

  it('covers the lines printed after an action, and leaves --json as sent', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const effects = { settled: true, page: 'unchanged', url: URL_AS_SENT, title: `T${CLEAR}` }
    const response = { id: '1', ok: true, result: { effects }, _meta: { runtimeId: 'r' } } as const
    printBrowserResult(response, false, () => `Clicked${CLEAR}`)
    printBrowserResult(response, true, () => '')
    expect(log.mock.calls).toEqual([
      [`Clicked\nNow at ${URL_AS_SENT} — T\n(no changes)`],
      [JSON.stringify(response, null, 2)]
    ])
  })

  it('keeps JSON valid when a value holds a control character', () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const result = '{"label":"A\u009b"}'
    printBrowserResult({ id: '1', ok: true, result, _meta: { runtimeId: 'r' } }, false, String)
    expect(log.mock.calls).toEqual([[String.raw`{"label":"A\u009b"}`]])
  })
})
