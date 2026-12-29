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
})

describe('formatLarkListedMessage interactive card mentions and Card 2.0 payloads', () => {
  const names = new Map([['ou_maya', 'Maya']])

  it('counts each person in a grouped mention before resolving the next card tag', () => {
    const content = 'Review: <at ids=ou_a,ou_b></at> Lead: <at id=ou_c></at>'
    const bodyContent = JSON.stringify({
      schema: '2.0',
      body: { elements: [{ tag: 'markdown', content }] }
    })
    const mentions = ['Lin', 'Rui', 'Alex'].map((name, i) => ({
      key: `@_user_${i + 1}`,
      openId: `ou_reader_${i}`,
      name
    }))
    const message = { msgType: 'interactive', bodyContent, mentions }
    expect(formatLarkListedMessage(message)).toBe('Review: @Lin @Rui Lead: @Alex')
    expect(formatLarkListedMessage({ ...message, mentions: mentions.slice(0, 1) })).toBe(content)

    const partial = mentions.map((mention, i) => (i === 1 ? { ...mention, name: '' } : mention))
    expect(
      formatLarkListedMessage({
        ...message,
        bodyContent: bodyContent.replace('></at>', '>Team</at>'),
        mentions: partial
      })
    ).toBe('Review: <at ids=ou_a,ou_b>Team</at> Lead: @Alex')
  })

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

  it('keeps table cells under their displayed columns when a card omits a value', () => {
    const table = {
      tag: 'table',
      columns: [
        { name: 'model', display_name: 'Model', data_type: 'text' },
        { name: 'score', display_name: 'Score', data_type: 'number' },
        { name: 'status', display_name: 'Status', data_type: 'options' }
      ],
      rows: [
        { score: 0, model: 'Alpha', status: [{ text: 'Retry', color: 'red' }], extra: 'hidden' },
        { model: 'Beta | 99', status: 'Pending' }
      ]
    }
    const bodyContent = JSON.stringify({ schema: '2.0', body: { elements: [table] } })
    expect(formatLarkListedMessage({ msgType: 'interactive', bodyContent })).toBe(
      'Model | Score | Status\nAlpha | 0 | Retry\nBeta \\| 99 |  | Pending'
    )
  })

  it('escapes a pipe in a resolved name only inside the table', () => {
    const tag = '<at id=ou_sender></at>'
    const table = {
      tag: 'table',
      columns: [
        { name: 'owner', display_name: 'Owner', data_type: 'markdown' },
        { name: 'score', display_name: 'Score', data_type: 'number' }
      ],
      rows: [{ owner: tag, score: 92 }]
    }
    const body = { elements: [{ tag: 'markdown', content: tag }, table] }
    const bodyContent = JSON.stringify({ schema: '2.0', body })
    const mentions = [1, 2].map((i) => ({
      key: `@_user_${i}`,
      openId: 'ou_reader',
      name: 'Maya | Ops'
    }))
    expect(formatLarkListedMessage({ msgType: 'interactive', bodyContent, mentions })).toBe(
      '@Maya | Ops\nOwner | Score\n@Maya \\| Ops | 92'
    )
  })

  it('removes the receiving bot tag without erasing a literal mention key in a table', () => {
    const body = {
      elements: [
        { tag: 'markdown', content: '<at id=ou_sender mention_key=@_user_1></at> Compare' },
        {
          tag: 'table',
          columns: [{ name: 'sample', data_type: 'text' }],
          rows: [{ sample: '@_user_1' }]
        }
      ]
    }
    const content = JSON.stringify({ user_dsl: JSON.stringify({ schema: '2.0', body }) })
    const mentions = [{ key: '@_user_1', openId: 'ou_scout', name: 'Scout' }]
    expect(extractLarkMessageText('interactive', content, mentions, 'ou_scout')).toBe(
      'Compare\n@_user_1'
    )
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

  it('keeps Card 2.0 container, column set and column links in reading order and skips callbacks', () => {
    const card = JSON.stringify({
      schema: '2.0',
      body: {
        elements: [
          {
            tag: 'interactive_container',
            behaviors: [{ type: 'open_url', default_url: 'https://a.test/guide' }],
            elements: [{ tag: 'markdown', content: 'Guide' }]
          },
          {
            tag: 'interactive_container',
            behaviors: [{ type: 'callback', value: { url: 'https://a.test/hidden' } }],
            elements: [{ tag: 'markdown', content: 'Approve' }]
          },
          {
            tag: 'column_set',
            action: { multi_url: { url: 'https://a.test/overview' } },
            columns: [
              {
                tag: 'column',
                action: { multi_url: { url: 'https://a.test/status' } },
                elements: [{ tag: 'markdown', content: 'Status' }]
              },
              {
                tag: 'column',
                action: { multi_url: { url: 'https://a.test/logs' } },
                elements: [{ tag: 'markdown', content: 'Logs' }]
              }
            ]
          }
        ]
      }
    })
    expect(extractLarkCardText(card)).toBe(
      'https://a.test/guide\nGuide\nApprove\nhttps://a.test/overview\nhttps://a.test/status\nStatus\nhttps://a.test/logs\nLogs'
    )
  })

  it('keeps the address of link buttons in either card version, also when two share one', () => {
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
    expect(extractLarkCardText(card2)).toBe(
      'Read (https://a.test/guide)\nRead again (https://a.test/guide)\nApprove'
    )
    expect(extractLarkCardText(card1)).toBe(
      'Open (https://a.test/open)\nLogs (https://a.test/logs)'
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
})
