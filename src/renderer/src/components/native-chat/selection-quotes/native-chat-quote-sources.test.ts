// @vitest-environment happy-dom

import { afterEach, describe, expect, it } from 'vitest'
import { formatNativeChatQuote } from '../../../../../shared/native-chat/input/quotes/native-chat-quote-selection'
import {
  nativeChatSentQuotes,
  quoteSourceMessageId,
  rememberNativeChatQuoteSource
} from './native-chat-quote-sources'

afterEach(() => {
  localStorage.clear()
  document.body.innerHTML = ''
})

const sourcesOf = (markdown: string): string[][] =>
  nativeChatSentQuotes(markdown).map((quote) => quote.messageIds)

describe('native chat quote sources', () => {
  it('finds the source message of each sent quote that Add to chat wrote', () => {
    rememberNativeChatQuoteSource('First answer\n\nwith a gap  ', 'msg-1')
    rememberNativeChatQuoteSource('Second answer', 'msg-2')
    const sent = `${formatNativeChatQuote('First answer\n\nwith a gap  ')}Why?\n\n${formatNativeChatQuote('Second answer')}And this?`

    expect(nativeChatSentQuotes(sent)).toEqual([
      { line: 0, messageIds: ['msg-1'], firstLine: 'First answer' },
      { line: 6, messageIds: ['msg-2'], firstLine: 'Second answer' }
    ])
  })

  it('offers nothing for a quote it never saw, a message with no quote, or a quote in code', () => {
    rememberNativeChatQuoteSource('Known', 'msg-1')

    expect(sourcesOf('> Typed by hand\n\nhello')).toEqual([])
    expect(sourcesOf('Known')).toEqual([])
    expect(sourcesOf('~~~text\n> Known\n~~~')).toEqual([])
    expect(sourcesOf('~~~\n~~~text\n> Known\n~~~')).toEqual([])
    expect(sourcesOf('````md\n```\n> Known\n````\n> Known')).toEqual([['msg-1']])
  })

  it('keeps each message that quoted the same text, newest first', () => {
    rememberNativeChatQuoteSource('Same text', 'chat-a-msg')
    rememberNativeChatQuoteSource('Same text', 'chat-b-msg')
    rememberNativeChatQuoteSource('Same text', 'chat-a-msg')

    expect(sourcesOf('> Same text')).toEqual([['chat-a-msg', 'chat-b-msg']])
  })

  it('stores nothing for a quote from no lasting message, and keeps other sources', () => {
    rememberNativeChatQuoteSource('Same text', null)
    rememberNativeChatQuoteSource('Same text', 'pending:send-1')
    rememberNativeChatQuoteSource('Same text', 'launch-pending:launch-1')
    expect(sourcesOf('> Same text')).toEqual([])

    rememberNativeChatQuoteSource('Same text', 'msg-1')
    rememberNativeChatQuoteSource('Same text', null)
    expect(sourcesOf('> Same text')).toEqual([['msg-1']])
  })

  it('matches the quote the composer keeps after it strips hidden characters', () => {
    rememberNativeChatQuoteSource('a\u200Db', 'msg-1')

    expect(sourcesOf('> ab')).toEqual([['msg-1']])
  })

  it('gives nothing when storage holds something else', () => {
    localStorage.setItem('orca.nativeChat.quoteSources', '{not json')

    expect(sourcesOf('> Same text')).toEqual([])
  })

  it('reads the message of a selection from its row, also inside a shadow root', () => {
    document.body.innerHTML =
      '<div data-native-chat-message-id="msg-9"><p><strong>bold</strong> text</p><div id="card"></div></div>'
    const range = document.createRange()
    range.selectNodeContents(document.querySelector('strong')!.firstChild!)
    expect(quoteSourceMessageId(range)).toBe('msg-9')

    const shadow = document.getElementById('card')!.attachShadow({ mode: 'open' })
    shadow.innerHTML = '<pre><code>diff line</code></pre>'
    range.selectNodeContents(shadow.querySelector('code')!.firstChild!)
    expect(quoteSourceMessageId(range)).toBe('msg-9')
  })
})
