import { describe, expect, it } from 'vitest'
import {
  extractLarkCardText,
  extractLarkMessageText,
  formatLarkListedMessage,
  replaceLarkMentionPlaceholders
} from './lark-message-text'

const post = (nodes: unknown[]) => JSON.stringify({ title: '', content: [nodes] })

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

  it('treats a post with only an attachment after removing the bot mention as unreadable', () => {
    const mentions = [{ key: '@_user_1', openId: 'ou_bot' }]
    const content = post([
      { tag: 'at', user_id: '@_user_1' },
      { tag: 'text', text: ' ' },
      { tag: 'media', file_key: 'file_v2_fixture', image_key: 'img_v2_fixture' }
    ])
    expect(extractLarkMessageText('post', content, mentions, 'ou_bot')).toBeNull()
  })

  it('treats an image-only post like a standalone image', () => {
    const content = post([{ tag: 'img', image_key: 'img_v2_fixture' }])
    expect(extractLarkMessageText('post', content, [])).toBeNull()
  })

  it.each([
    ['share_chat', '{"chat_id":"oc_fixture"}'],
    ['location', '{"name":"Office","longitude":"0","latitude":"0"}']
  ])('keeps readable %s content for the agent', (type, content) => {
    expect(extractLarkMessageText(type, content, [])).toBe(content)
  })

  it('reads a card as its words, not its JSON', () => {
    const card = '{"title":"Deploy","elements":[[{"tag":"text","text":"ship it"}]]}'
    expect(extractLarkMessageText('interactive', card, [])).toBe('Deploy\nship it')
  })

  it('removes only the complete bot mention key, replaces other placeholders with names, and keeps line breaks', () => {
    const mentions = [
      { key: '@_user_1', openId: 'ou_bot', name: 'Scout' },
      { key: '@_user_10', openId: 'ou_maya', name: 'Maya' }
    ]
    const content = JSON.stringify({ text: '@_user_1 hi @_user_10\n  if ready:\n    run()' })
    expect(extractLarkMessageText('text', content, mentions, 'ou_bot')).toBe(
      'hi @Maya\n  if ready:\n    run()'
    )
  })

  it('substitutes all mention placeholders when botOpenId is omitted (topic history path)', () => {
    const mentions = [
      { key: '@_user_1', openId: 'ou_bot', name: 'Scout' },
      { key: '@_user_2', openId: 'ou_pip', name: 'Pip' }
    ]
    const content = JSON.stringify({ text: '@_user_1 hand off to @_user_2' })
    expect(extractLarkMessageText('text', content, mentions)).toBe('@Scout hand off to @Pip')
  })

  it('leaves @all alone and leaves placeholders unchanged when mentions are missing or unnamed', () => {
    const withAll = [
      { key: '@all', openId: 'all', name: 'All' },
      { key: '@_user_1', openId: 'ou_maya', name: 'Maya' }
    ]
    expect(
      extractLarkMessageText('text', JSON.stringify({ text: '@all ask @_user_1' }), withAll)
    ).toBe('@all ask @Maya')
    expect(
      extractLarkMessageText(
        'text',
        JSON.stringify({ text: '@_all check in' }),
        [{ key: '@_all', openId: 'all', name: 'Everyone' }],
        'ou_bot'
      )
    ).toBe('@all check in')
    expect(
      extractLarkMessageText('text', JSON.stringify({ text: '@all @_user_1 check in' }), [])
    ).toBe('@all @_user_1 check in')
    expect(
      extractLarkMessageText(
        'text',
        JSON.stringify({ text: '@_user_1 check in' }),
        [{ key: '@_user_1', openId: 'ou_maya' }],
        'ou_bot'
      )
    ).toBe('@_user_1 check in')
  })

  it('replaces placeholders in one pass without cascading rewrites or $ expansion', () => {
    const mentions = [
      { key: '@_user_1', openId: 'ou_first', name: 'Cost $1 $& @_user_2' },
      { key: '@_user_2', openId: 'ou_second', name: 'Pip' }
    ]
    expect(replaceLarkMentionPlaceholders('@_user_1 and @_user_2', mentions)).toBe(
      '@Cost $1 $& @_user_2 and @Pip'
    )
  })
})

describe('extractLarkMessageText post anchors', () => {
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

  it('keeps the spacing around a label that is the address, and ignores a blank destination', () => {
    const content = post([
      { tag: 'text', text: 'see' },
      { tag: 'a', text: ' https://x.test ', href: 'https://x.test' },
      { tag: 'a', text: 'guide', href: '   ' }
    ])
    expect(extractLarkMessageText('post', content, [])).toBe('see https://x.test guide')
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

describe('extractLarkMessageText post mentions', () => {
  const mentions = [
    { key: '@_user_1', openId: 'ou_bot', name: 'Scout' },
    { key: '@_user_2', openId: 'ou_maya', name: 'Maya' }
  ]

  it('replaces people a post mentions with names and removes only the bot', () => {
    const content = post([
      { tag: 'at', user_id: '@_user_1', user_name: '' },
      { tag: 'text', text: ' ask ' },
      { tag: 'at', user_id: '@_user_2', user_name: '' },
      { tag: 'text', text: ' about the deploy' }
    ])
    expect(extractLarkMessageText('post', content, mentions, 'ou_bot')).toBe(
      'ask @Maya about the deploy'
    )
  })

  it('drops the bot mention even when text follows it without a space', () => {
    const content = post([
      { tag: 'at', user_id: '@_user_1', user_name: '' },
      { tag: 'text', text: 'hello' }
    ])
    expect(extractLarkMessageText('post', content, mentions, 'ou_bot')).toBe('hello')
  })

  it('keeps another person mention apart from the word that follows it', () => {
    const content = post([
      { tag: 'at', user_id: '@_user_1', user_name: '' },
      { tag: 'at', user_id: '@_user_2', user_name: '' },
      { tag: 'text', text: 'hi' }
    ])
    expect(extractLarkMessageText('post', content, mentions, 'ou_bot')).toBe('@Maya hi')
  })

  it('keeps punctuation that follows a person mention attached to it', () => {
    const content = post([
      { tag: 'text', text: 'thanks ' },
      { tag: 'at', user_id: '@_user_2', user_name: '' },
      { tag: 'text', text: ', please' }
    ])
    expect(extractLarkMessageText('post', content, mentions, 'ou_bot')).toBe('thanks @Maya, please')
  })

  it('leaves post placeholders unchanged when mentions metadata is missing', () => {
    const content = post([
      { tag: 'text', text: 'ask ' },
      { tag: 'at', user_id: '@_user_2', user_name: '' }
    ])
    expect(extractLarkMessageText('post', content, [], 'ou_bot')).toBe('ask @_user_2')
  })
})

describe('formatLarkListedMessage interactive card mentions and Card 2.0 payloads', () => {
  const names = new Map([['ou_maya', 'Maya']])

  it('resolves <at id=ou_...> mentions to names in local cached and raw Card 2.0 markdown', () => {
    expect(
      formatLarkListedMessage(
        { msgType: 'interactive', bodyContent: '{}' },
        {
          localCardText: 'Ping <at id=ou_maya></at>, <at id=all></at>, and <at id=ou_other></at>',
          mentionNames: names
        }
      )
    ).toBe('Ping @Maya, @all, and <at id=ou_other></at>')

    const rawCard2 = JSON.stringify({
      schema: '2.0',
      config: { wide_screen_mode: true, update_multi: true },
      body: {
        elements: [{ tag: 'markdown', content: 'Hello <at id=ou_maya></at> from Card 2.0' }]
      }
    })
    expect(
      formatLarkListedMessage(
        { msgType: 'interactive', bodyContent: rawCard2 },
        { mentionNames: names }
      )
    ).toBe('Hello @Maya from Card 2.0')
  })

  it('returns [card] for Lark im/v1/messages downgraded Card 2.0 read-back payload', () => {
    const downgraded = JSON.stringify({
      title: null,
      elements: [
        [
          { tag: 'img', image_key: 'img_v3_placeholder' },
          { tag: 'text', text: ' ' }
        ]
      ]
    })
    expect(extractLarkCardText(downgraded)).toBe('[card]')
  })

  it('keeps the address a link hides in a card Lark returns in its normal form, once', () => {
    const bodyContent = JSON.stringify({
      title: 'Release',
      elements: [
        [
          { tag: 'text', text: 'Read ' },
          { tag: 'a', text: 'the guide ', href: 'https://docs.acme.example/guide' },
          { tag: 'text', text: 'or ' },
          { tag: 'a', text: 'https://acme.example/faq', href: 'https://acme.example/faq' },
          { tag: 'a', text: ', then ask' }
        ]
      ]
    })
    expect(formatLarkListedMessage({ msgType: 'interactive', bodyContent })).toBe(
      'Release\nRead the guide (https://docs.acme.example/guide) or https://acme.example/faq, then ask'
    )
  })

  it('keeps the address of link buttons in either card version, once per card', () => {
    const button = (label: string, link: object) => ({
      tag: 'button',
      text: { tag: 'plain_text', content: label },
      ...link
    })
    const opens = (url: string) => ({ behaviors: [{ type: 'open_url', default_url: url }] })
    const card2 = JSON.stringify({
      schema: '2.0',
      body: {
        elements: [
          button('Read', opens('https://a.test/guide')),
          button('Read again', opens('https://a.test/guide')),
          button('Approve', { behaviors: [{ type: 'callback', value: { url: 'no' } }] })
        ]
      }
    })
    const card1 = JSON.stringify({
      elements: [
        {
          tag: 'action',
          actions: [
            button('Open', { url: 'https://a.test/open' }),
            button('Logs', { multi_url: { url: 'https://a.test/logs' } })
          ]
        }
      ]
    })
    expect(extractLarkCardText(card2)).toBe('Read (https://a.test/guide)\nRead again\nApprove')
    expect(extractLarkCardText(card1)).toBe(
      'Open (https://a.test/open)\nLogs (https://a.test/logs)'
    )
  })

  it('leaves a mention key inside an address out of mention replacement', () => {
    const bodyContent = JSON.stringify({
      elements: [
        [
          { tag: 'at', user_id: '@_user_1' },
          { tag: 'a', text: 'Read', href: 'https://a.test/@_user_1/docs' }
        ]
      ]
    })
    const mentions = [{ key: '@_user_1', openId: 'ou_ada', name: 'Ada' }]
    expect(formatLarkListedMessage({ msgType: 'interactive', bodyContent, mentions })).toBe(
      '@Ada Read (https://a.test/%40_user_1/docs)'
    )
  })

  it('recurses through Card 1.0 div, column_set, note, and action button elements', () => {
    const card1 = JSON.stringify({
      header: {
        title: { tag: 'plain_text', content: 'Deploy Review' },
        subtitle: { tag: 'plain_text', content: 'Production' }
      },
      elements: [
        {
          tag: 'div',
          text: { tag: 'lark_md', content: 'Release **v2.4** ready' },
          fields: [{ is_short: true, text: { tag: 'lark_md', content: '**Env:** prod' } }],
          extra: { tag: 'button', text: { tag: 'plain_text', content: 'Inspect' } }
        },
        {
          tag: 'column_set',
          columns: [
            { tag: 'column', elements: [{ tag: 'markdown', content: 'Col A' }] },
            {
              tag: 'column',
              elements: [{ tag: 'div', text: { tag: 'plain_text', content: 'Col B' } }]
            }
          ]
        },
        {
          tag: 'note',
          elements: [
            { tag: 'img', img_key: 'img_icon' },
            { tag: 'plain_text', content: 'Updated 2m ago' }
          ]
        },
        {
          tag: 'action',
          actions: [{ tag: 'button', text: { tag: 'plain_text', content: 'Approve' } }]
        }
      ]
    })
    expect(extractLarkCardText(card1)).toBe(
      [
        'Deploy Review',
        'Production',
        'Release **v2.4** ready',
        '**Env:** prod',
        'Inspect',
        'Col A',
        'Col B',
        'Updated 2m ago',
        'Approve'
      ].join('\n')
    )
  })

  it('recurses through nested-only Card 2.0 elements and resolves @-mentions', () => {
    const nestedCard2 = JSON.stringify({
      schema: '2.0',
      body: {
        elements: [
          {
            tag: 'column_set',
            columns: [
              {
                tag: 'column',
                elements: [
                  { tag: 'markdown', content: 'Owner <at id=ou_maya></at>' },
                  { tag: 'plain_text', content: 'Status: green' }
                ]
              }
            ]
          },
          {
            tag: 'collapsible_panel',
            header: { title: { tag: 'plain_text', content: 'Logs' } },
            elements: [{ tag: 'plain_text', content: '0 errors' }]
          }
        ]
      }
    })
    expect(
      formatLarkListedMessage(
        { msgType: 'interactive', bodyContent: nestedCard2 },
        { mentionNames: names }
      )
    ).toBe('Owner @Maya\nStatus: green\nLogs\n0 errors')
  })

  it('returns [card] for raw template card payloads so read can fall back to downgraded text', () => {
    const templateCard = JSON.stringify({
      type: 'template',
      data: { template_id: 'AAq123', template_variable: { title: 'Incident #42' } }
    })
    expect(extractLarkCardText(templateCard)).toBe('[card]')
  })
})
