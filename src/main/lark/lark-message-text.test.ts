import { describe, expect, it } from 'vitest'
import { extractLarkMessageText } from './lark-message-text'

describe('extractLarkMessageText', () => {
  it.each([
    ['image', '{"image_key":"img_v2_fixture"}'],
    ['file', '{"file_key":"file_v2_fixture","file_name":"example.txt"}'],
    ['audio', '{"file_key":"file_v2_fixture","duration":2000}'],
    ['media', '{"file_key":"file_v2_fixture","image_key":"img_v2_fixture","duration":2000}'],
    ['sticker', '{"file_key":"file_v2_fixture"}']
  ])('does not turn %s metadata into a prompt', (type, content) => {
    expect(extractLarkMessageText(type, content, [])).toBeNull()
  })

  it.each([
    ['interactive', '{"title":"Deploy","elements":[[{"tag":"text","text":"ship it"}]]}'],
    ['share_chat', '{"chat_id":"oc_fixture"}'],
    ['location', '{"name":"Office","longitude":"0","latitude":"0"}']
  ])('keeps readable %s content for the agent', (type, content) => {
    expect(extractLarkMessageText(type, content, [])).toBe(content)
  })

  it('removes only the complete bot mention key and keeps line breaks', () => {
    const mentions = [
      { key: '@_user_1', openId: 'ou_bot', name: 'Scout' },
      { key: '@_user_10', openId: 'ou_maya', name: 'Maya' }
    ]
    const content = JSON.stringify({ text: '@_user_1 hi @_user_10\n  if ready:\n    run()' })
    expect(extractLarkMessageText('text', content, mentions, 'ou_bot')).toBe(
      'hi @_user_10\n  if ready:\n    run()'
    )
  })
})

describe('extractLarkMessageText post anchors', () => {
  const post = (nodes: unknown[]) => JSON.stringify({ title: '', content: [nodes] })

  it('keeps an anchor destination beside a different label', () => {
    const content = post([
      { tag: 'text', text: 'Summarize ' },
      { tag: 'a', text: 'this document', href: 'https://example.com/design' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe(
      'Summarize this document (https://example.com/design)'
    )
  })

  it('does not repeat a destination that is already the label', () => {
    const content = post([{ tag: 'a', text: 'https://x.test', href: 'https://x.test' }])
    expect(extractLarkMessageText('post', content, [])).toBe('https://x.test')
  })

  it('emits the destination alone for an anchor without a visible label', () => {
    const content = post([
      { tag: 'text', text: 'see ' },
      { tag: 'a', href: 'https://example.com/bare' },
      { tag: 'text', text: ' and ' },
      { tag: 'a', text: '  ', href: 'https://example.com/blank' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe(
      'see https://example.com/bare and https://example.com/blank'
    )
  })

  it('places the destination before trailing label whitespace', () => {
    const content = post([
      { tag: 'text', text: 'See ' },
      { tag: 'a', text: 'spec ', href: 'https://example.com/spec' },
      { tag: 'text', text: 'first' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe(
      'See spec (https://example.com/spec) first'
    )
  })

  it('ignores a missing, empty or non-string destination', () => {
    const content = post([
      { tag: 'a', text: 'one ' },
      { tag: 'a', text: 'two ', href: '' },
      { tag: 'a', text: 'three', href: 42 }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe('one two three')
  })

  it('leaves image nodes without text', () => {
    const content = post([
      { tag: 'text', text: 'look' },
      { tag: 'img', image_key: 'img_v2_123', href: 'https://example.com/img' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe('look')
  })
})
