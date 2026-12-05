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
})

describe('native chat quote sources', () => {
  it('finds the source message of each sent quote that Add to chat wrote', () => {
    rememberNativeChatQuoteSource('First answer\n\nwith a gap  ', 'msg-1')
    rememberNativeChatQuoteSource('Second answer', 'msg-2')
    const sent = `${formatNativeChatQuote('First answer\n\nwith a gap  ')}Why?\n\n${formatNativeChatQuote('Second answer')}And this?`

    expect(nativeChatSentQuotes(sent)).toEqual([
      { line: 0, messageId: 'msg-1', firstLine: 'First answer' },
      { line: 6, messageId: 'msg-2', firstLine: 'Second answer' }
    ])
  })

  it('offers nothing for a quote it never saw or a message with no quote', () => {
    rememberNativeChatQuoteSource('Known', 'msg-1')

    expect(nativeChatSentQuotes('> Typed by hand\n\nhello')).toEqual([])
    expect(nativeChatSentQuotes('Known')).toEqual([])
  })

  it('keeps the newest source of a quote and survives bad storage', () => {
    rememberNativeChatQuoteSource('Same text', 'old')
    rememberNativeChatQuoteSource('Same text', 'new')
    expect(nativeChatSentQuotes('> Same text')).toEqual([
      { line: 0, messageId: 'new', firstLine: 'Same text' }
    ])

    localStorage.setItem('orca.nativeChat.quoteSources', '{not json')
    expect(nativeChatSentQuotes('> Same text')).toEqual([])
  })

  it('reads the message of a selection from its row', () => {
    document.body.innerHTML =
      '<div data-native-chat-message-id="msg-9"><p><strong>bold</strong> text</p></div>'
    const range = document.createRange()
    range.selectNodeContents(document.querySelector('strong')!.firstChild!)

    expect(quoteSourceMessageId(range)).toBe('msg-9')
  })
})
