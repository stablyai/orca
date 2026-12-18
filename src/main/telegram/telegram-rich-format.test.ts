import { describe, expect, it } from 'vitest'
import { TelegramApiError, type TelegramRichText } from './telegram-api-types'
import {
  buildTelegramRichMessage,
  evaluateTelegramRichMessage,
  measureRichBlocks,
  shouldFallbackFromRichMessageError,
  shouldSendRichMessage,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES,
  TELEGRAM_RICH_MAX_BLOCKS,
  TELEGRAM_RICH_MAX_CHARS,
  TELEGRAM_RICH_MAX_TABLE_COLUMNS
} from './telegram-rich-format'
import { readMarkdownTableBlock, TELEGRAM_RICH_MAX_TABLE_BODY_ROWS } from './telegram-rich-tables'

describe('telegram-rich-format centralized routing policy', () => {
  it('skips empty and whitespace-only markdown', () => {
    expect(evaluateTelegramRichMessage('   \n\t  ')).toEqual({ useRich: false, reason: 'empty' })
    expect(buildTelegramRichMessage('')).toBeNull()
  })

  it('keeps short plain and lightly formatted replies on standard HTML sendMessage', () => {
    const shortProse = 'All checks passed. Check **staging** with `pnpm test`.'
    expect(evaluateTelegramRichMessage(shortProse)).toEqual({
      useRich: false,
      reason: 'plain_short_reply'
    })
    expect(shouldSendRichMessage(shortProse, [shortProse])).toBe(false)

    const shortStructured = '## Summary\n\n- Build green\n- Tests passed'
    expect(evaluateTelegramRichMessage(shortStructured)).toEqual({
      useRich: false,
      reason: 'plain_short_reply'
    })
  })

  it('keeps unstructured long plain prose on HTML chunks / reply.md', () => {
    const longPlain = ['alpha', 'bravo'].map((tag) => `${tag} ${'word '.repeat(600)}`).join('\n\n')
    expect(evaluateTelegramRichMessage(longPlain)).toEqual({
      useRich: false,
      reason: 'unstructured_long_reply'
    })
  })

  it('selects sendRichMessage for valid GFM tables with alignments and compact threshold', () => {
    const narrow = [
      '| Service | Status | Latency |',
      '| :--- | :---: | ---: |',
      '| **API** | Healthy | `42ms` |',
      '| Worker | | 310ms |'
    ].join('\n')
    const narrowDecision = evaluateTelegramRichMessage(narrow)
    expect(narrowDecision.useRich).toBe(true)
    if (narrowDecision.useRich) {
      expect(narrowDecision.reason).toBe('table')
      expect(narrowDecision.richMessage.blocks).toEqual([
        {
          type: 'table',
          is_bordered: true,
          is_striped: true,
          cells: [
            [
              { text: 'Service', is_header: true, align: 'left', valign: 'middle' },
              { text: 'Status', is_header: true, align: 'center', valign: 'middle' },
              { text: 'Latency', is_header: true, align: 'right', valign: 'middle' }
            ],
            [
              { text: { type: 'bold', text: 'API' }, align: 'left', valign: 'middle' },
              { text: 'Healthy', align: 'center', valign: 'middle' },
              { text: { type: 'code', text: '42ms' }, align: 'right', valign: 'middle' }
            ],
            [
              { text: 'Worker', align: 'left', valign: 'middle' },
              { align: 'center', valign: 'middle' },
              { text: '310ms', align: 'right', valign: 'middle' }
            ]
          ]
        }
      ])
    }

    const compact = [
      '| Repo | PR | Status | Author |',
      '| --- | --- | --- | --- |',
      '| orca | #70497 | Ready | envestcc |'
    ].join('\n')
    const compactDecision = evaluateTelegramRichMessage(compact)
    expect(compactDecision.useRich).toBe(true)
    if (compactDecision.useRich) {
      expect(compactDecision.richMessage.blocks[0]).toMatchObject({
        type: 'table',
        is_compact: true
      })
    }
  })

  it('selects sendRichMessage for collapsible long code blocks and long blockquotes (Bot API 10.5 blocks schema)', () => {
    const longCodeLines = Array.from(
      { length: TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES },
      (_, i) => `const step_${i} = ${i}`
    ).join('\n')
    const codeDecision = evaluateTelegramRichMessage(`\`\`\`ts\n${longCodeLines}\n\`\`\``)
    expect(codeDecision.useRich).toBe(true)
    if (codeDecision.useRich) {
      expect(codeDecision.reason).toBe('collapsible_block')
      expect(codeDecision.richMessage.blocks).toEqual([
        {
          type: 'expandable_blockquote',
          blocks: [{ type: 'pre', text: longCodeLines, language: 'ts' }]
        }
      ])
    }

    const longQuote = Array.from(
      { length: TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES },
      (_, i) => `> Quoted detail line ${i + 1}`
    ).join('\n')
    const quoteDecision = evaluateTelegramRichMessage(longQuote)
    expect(quoteDecision.useRich).toBe(true)
    if (quoteDecision.useRich) {
      expect(quoteDecision.reason).toBe('collapsible_block')
      expect(quoteDecision.richMessage.blocks[0]).toMatchObject({
        type: 'expandable_blockquote'
      })
    }
  })

  it('selects sendRichMessage for long structured replies between 4 KB and 32 KB', () => {
    const sections = Array.from(
      { length: 8 },
      (_, i) => `## Section ${i + 1}\n\n- Item ${'detail '.repeat(80).trim()}`
    ).join('\n\n')
    expect(sections.length).toBeGreaterThan(4096)
    expect(sections.length).toBeLessThan(TELEGRAM_RICH_MAX_CHARS)

    const decision = evaluateTelegramRichMessage(sections, { footerText: 'Scout · 3s' })
    expect(decision.useRich).toBe(true)
    if (decision.useRich) {
      expect(decision.reason).toBe('long_structured_reply')
      expect(decision.richMessage.blocks.at(-1)).toEqual({ type: 'footer', text: 'Scout · 3s' })
    }
  })

  it('rejects replies exceeding official Telegram limits (32,768 chars, 500 blocks, 20 table cols, 16 depth)', () => {
    const tooManyChars = `# Huge Report\n\n${'x'.repeat(TELEGRAM_RICH_MAX_CHARS + 50)}`
    expect(evaluateTelegramRichMessage(tooManyChars)).toEqual({
      useRich: false,
      reason: 'exceeds_char_limit'
    })

    const tooManyBlocks = [
      '| K | V |',
      '| --- | --- |',
      ...Array.from({ length: TELEGRAM_RICH_MAX_BLOCKS }, (_, i) => `| k${i} | v${i} |`)
    ].join('\n')
    expect(evaluateTelegramRichMessage(tooManyBlocks)).toEqual({
      useRich: false,
      reason: 'exceeds_block_limit'
    })

    const cols = TELEGRAM_RICH_MAX_TABLE_COLUMNS + 1
    const wideHeader = `| ${Array.from({ length: cols }, (_, i) => `C${i}`).join(' | ')} |`
    const wideDelim = `| ${Array.from({ length: cols }, () => '---').join(' | ')} |`
    const wideRow = `| ${Array.from({ length: cols }, (_, i) => `V${i}`).join(' | ')} |`
    expect(evaluateTelegramRichMessage(`${wideHeader}\n${wideDelim}\n${wideRow}`)).toEqual({
      useRich: false,
      reason: 'table_too_wide'
    })

    const deepQuotes = `${'> '.repeat(18)}too deep`
    expect(evaluateTelegramRichMessage(deepQuotes)).toEqual({
      useRich: false,
      reason: 'exceeds_depth_limit'
    })

    const overflowRow = '| A | B |\n| --- | --- |\n| 1 | 2 | EXTRA |'
    expect(evaluateTelegramRichMessage(overflowRow)).toEqual({
      useRich: false,
      reason: 'table_row_overflow'
    })
    expect(buildTelegramRichMessage(overflowRow)).toBeNull()
  })

  it('stops table rows at block-start lines without swallowing headings, quotes, lists, or fences', () => {
    const md = [
      '| Key | Value |',
      '| --- | --- |',
      '| a | 1 |',
      '# Result | important | KEEP',
      '> Quoted | x | y',
      '- Bullet | p | q',
      '```txt',
      'code | m | n',
      '```'
    ].join('\n')

    const rich = buildTelegramRichMessage(md)
    expect(rich?.blocks).toEqual([
      {
        type: 'table',
        is_bordered: true,
        is_striped: true,
        cells: [
          [
            { text: 'Key', is_header: true, align: 'left', valign: 'middle' },
            { text: 'Value', is_header: true, align: 'left', valign: 'middle' }
          ],
          [
            { text: 'a', align: 'left', valign: 'middle' },
            { text: '1', align: 'left', valign: 'middle' }
          ]
        ]
      },
      { type: 'heading', size: 1, text: 'Result | important | KEEP' },
      { type: 'blockquote', blocks: [{ type: 'paragraph', text: 'Quoted | x | y' }] },
      { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: 'Bullet | p | q' }] }] },
      { type: 'pre', text: 'code | m | n', language: 'txt' }
    ])
  })

  it('keeps indented continuation lines and blank-line nested children inside their list item', () => {
    const md = [
      '| H1 | H2 |',
      '| --- | --- |',
      '| v1 | v2 |',
      '',
      '- parent',
      '  continued',
      '  - nested',
      '- sibling',
      '',
      '- with gap',
      '',
      '  - gap child',
      '',
      '  ```ts',
      '  const x = 1',
      '  ```',
      '',
      'Top level after list.'
    ].join('\n')

    const rich = buildTelegramRichMessage(md)
    expect(rich?.blocks.slice(1)).toEqual([
      {
        type: 'list',
        items: [
          {
            blocks: [
              { type: 'paragraph', text: 'parent\ncontinued' },
              { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: 'nested' }] }] }
            ]
          },
          { blocks: [{ type: 'paragraph', text: 'sibling' }] }
        ]
      },
      {
        type: 'list',
        items: [
          {
            blocks: [
              { type: 'paragraph', text: 'with gap' },
              { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: 'gap child' }] }] },
              { type: 'pre', text: 'const x = 1', language: 'ts' }
            ]
          }
        ]
      },
      { type: 'paragraph', text: 'Top level after list.' }
    ])
  })

  it('preserves nested emphasis and handles large repeated emphasis whose raw Markdown exceeds 32 KB', () => {
    const nested = buildTelegramRichMessage(
      '| K | V |\n| --- | --- |\n| a | **bold _italic_ ~~strike~~** and *one* *two* (*three*) |'
    )
    expect(nested?.blocks[0]).toMatchObject({
      type: 'table',
      cells: [
        [
          { text: 'K', is_header: true },
          { text: 'V', is_header: true }
        ],
        [
          { text: 'a' },
          {
            text: [
              {
                type: 'bold',
                text: [
                  'bold ',
                  { type: 'italic', text: 'italic' },
                  ' ',
                  { type: 'strikethrough', text: 'strike' }
                ]
              },
              ' and ',
              { type: 'italic', text: 'one' },
              ' ',
              { type: 'italic', text: 'two' },
              ' (',
              { type: 'italic', text: 'three' },
              ')'
            ]
          }
        ]
      ]
    })

    // 2,400 repeated `**mediumword** ` tokens = 36,010 raw Markdown chars (> 32 KB raw),
    // 26,406 UTF-8 rendered bytes (<= 32 KB), ~96 KB JSON payload (<= 128 KB).
    const repeated = `# Digest\n\n${'**mediumword** '.repeat(2400)}`
    expect(repeated.length).toBeGreaterThan(TELEGRAM_RICH_MAX_CHARS)
    const decision = evaluateTelegramRichMessage(repeated)
    expect(decision.useRich).toBe(true)
    if (decision.useRich) {
      expect(decision.reason).toBe('long_structured_reply')
      expect(decision.stats.textChars).toBeLessThanOrEqual(TELEGRAM_RICH_MAX_CHARS)
    }
  })

  it('handles escaped pipes, nested inline code/links, mailto, unsafe scheme unwrapping, lists, headings, and dividers', () => {
    const md = [
      '# Release Report',
      '',
      'Math stays literal: 2 * 3 * 4, foo_bar_baz, *.ts.',
      'Check ***all*** ~~old~~ [run `` `cmd` ``](https://example.com/path_(1)), [email](mailto:ops@example.com), and [bad](javascript:alert(1)).',
      '',
      '---',
      '',
      '- [x] Ship parser',
      '- [ ] Verify live clients',
      '  - Nested detail',
      '',
      '1. First step',
      '2. Second step',
      '',
      '| Pattern | Notes |',
      '| --- | --- |',
      '| `a\\|b` | [Docs](https://example.com/a?x=1&y=2) |'
    ].join('\n')

    const rich = buildTelegramRichMessage(md)
    expect(rich).not.toBeNull()
    expect(rich?.blocks).toEqual([
      { type: 'heading', size: 1, text: 'Release Report' },
      {
        type: 'paragraph',
        text: [
          'Math stays literal: 2 * 3 * 4, foo_bar_baz, *.ts.\nCheck ',
          { type: 'bold', text: { type: 'italic', text: 'all' } },
          ' ',
          { type: 'strikethrough', text: 'old' },
          ' ',
          {
            type: 'url',
            text: ['run ', { type: 'code', text: '`cmd`' }],
            url: 'https://example.com/path_(1)'
          },
          ', ',
          { type: 'email_address', text: 'email', email_address: 'ops@example.com' },
          ', and bad.'
        ]
      },
      { type: 'divider' },
      {
        type: 'list',
        items: [
          {
            blocks: [{ type: 'paragraph', text: 'Ship parser' }],
            has_checkbox: true,
            is_checked: true
          },
          {
            blocks: [
              { type: 'paragraph', text: 'Verify live clients' },
              {
                type: 'list',
                items: [{ blocks: [{ type: 'paragraph', text: 'Nested detail' }] }]
              }
            ],
            has_checkbox: true
          }
        ]
      },
      {
        type: 'list',
        items: [
          { blocks: [{ type: 'paragraph', text: 'First step' }], value: 1, type: '1' },
          { blocks: [{ type: 'paragraph', text: 'Second step' }], value: 2, type: '1' }
        ]
      },
      {
        type: 'table',
        is_bordered: true,
        is_striped: true,
        cells: [
          [
            { text: 'Pattern', is_header: true, align: 'left', valign: 'middle' },
            { text: 'Notes', is_header: true, align: 'left', valign: 'middle' }
          ],
          [
            { text: { type: 'code', text: 'a|b' }, align: 'left', valign: 'middle' },
            {
              text: { type: 'url', text: 'Docs', url: 'https://example.com/a?x=1&y=2' },
              align: 'left',
              valign: 'middle'
            }
          ]
        ]
      }
    ])
  })

  it('classifies fallback-eligible sendRichMessage API errors without masking rate limits or network failures', () => {
    const apiErr = (httpStatus: number, description: string, kind?: TelegramApiError['kind']) =>
      new TelegramApiError({
        method: 'sendRichMessage',
        httpStatus,
        errorCode: httpStatus,
        description,
        kind
      })

    expect(
      shouldFallbackFromRichMessageError(apiErr(400, 'Bad Request: RICH_MESSAGE_INVALID'))
    ).toBe(true)
    expect(
      shouldFallbackFromRichMessageError(apiErr(403, 'Forbidden: rich messages disabled'))
    ).toBe(true)
    expect(shouldFallbackFromRichMessageError(apiErr(404, 'Not Found'))).toBe(true)
    expect(shouldFallbackFromRichMessageError(apiErr(405, 'Method Not Allowed'))).toBe(true)
    expect(
      shouldFallbackFromRichMessageError(
        new TelegramApiError({
          method: 'sendRichMessage',
          httpStatus: 405,
          errorCode: 999,
          description: 'Method Not Allowed'
        })
      )
    ).toBe(true)
    expect(shouldFallbackFromRichMessageError(apiErr(413, 'Payload Too Large'))).toBe(true)
    expect(shouldFallbackFromRichMessageError(apiErr(501, 'Not Implemented'))).toBe(true)

    expect(shouldFallbackFromRichMessageError(apiErr(429, 'Too Many Requests'))).toBe(false)
    expect(shouldFallbackFromRichMessageError(apiErr(401, 'Unauthorized'))).toBe(false)
    expect(
      shouldFallbackFromRichMessageError(
        new TelegramApiError({
          method: 'sendRichMessage',
          httpStatus: 429,
          errorCode: 400,
          description: 'Too Many Requests'
        })
      )
    ).toBe(false)
    expect(
      shouldFallbackFromRichMessageError(
        new TelegramApiError({
          method: 'sendRichMessage',
          httpStatus: 401,
          errorCode: 400,
          description: 'Unauthorized'
        })
      )
    ).toBe(false)
    expect(shouldFallbackFromRichMessageError(apiErr(0, 'socket hang up', 'network'))).toBe(false)
    expect(shouldFallbackFromRichMessageError(new Error('unexpected'))).toBe(false)
  })

  it('keeps literal sentinel-like text intact, prevents placeholder DAG expansion, and aborts oversized traversal early', () => {
    const chainedLinks = ['[seed](https://example.com/0)']
    for (let i = 1; i <= 35; i += 1) {
      chainedLinks.push(`[\uE000L${i - 1}\uE001\uE000L${i - 1}\uE001](https://example.com/${i})`)
    }
    const md = `| Code | Links |\n| --- | --- |\n| \`ok\` \uE000C0\uE001 | ${chainedLinks.join(' ')} |`
    const decision = evaluateTelegramRichMessage(md)
    expect(decision.useRich).toBe(true)
    if (decision.useRich) {
      const table = decision.richMessage.blocks[0]
      expect(table?.type).toBe('table')
      if (table?.type === 'table') {
        expect(table.cells[1]?.[0]?.text).toEqual([{ type: 'code', text: 'ok' }, ' \uE000C0\uE001'])
        const linksCell = table.cells[1]?.[1]?.text
        expect(Array.isArray(linksCell)).toBe(true)
        if (Array.isArray(linksCell)) {
          // Each chained link keeps its literal sentinel text rather than re-expanding earlier links.
          expect(linksCell[2]).toEqual({
            type: 'url',
            text: '\uE000L0\uE001\uE000L0\uE001',
            url: 'https://example.com/1'
          })
        }
      }
      expect(decision.stats.textChars).toBeLessThan(2000)
    }

    // Even an externally constructed 2^40 shared-reference DAG must abort immediately on the char/node cap.
    let sharedDag: TelegramRichText = 'x'
    for (let i = 0; i < 40; i += 1) {
      sharedDag = [sharedDag, sharedDag]
    }
    expect(measureRichBlocks([{ type: 'paragraph', text: sharedDag }])).toEqual({
      ok: false,
      reason: 'exceeds_char_limit'
    })
  })

  it('keeps TAB-indented and mixed space+TAB nested list children attached to their parent item', () => {
    const tabMd = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '- parent',
      '\t- child',
      '- sibling'
    ].join('\n')
    expect(buildTelegramRichMessage(tabMd)?.blocks.slice(1)).toEqual([
      {
        type: 'list',
        items: [
          {
            blocks: [
              { type: 'paragraph', text: 'parent' },
              { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: 'child' }] }] }
            ]
          },
          { blocks: [{ type: 'paragraph', text: 'sibling' }] }
        ]
      }
    ])

    const mixedMd = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '  - spaced parent',
      '\t- tab child at col 4',
      '  - spaced sibling',
      '',
      '  - gap parent',
      '',
      '\t- gap tab child',
      '  - after'
    ].join('\n')
    expect(buildTelegramRichMessage(mixedMd)?.blocks.slice(1)).toEqual([
      {
        type: 'list',
        items: [
          {
            blocks: [
              { type: 'paragraph', text: 'spaced parent' },
              {
                type: 'list',
                items: [{ blocks: [{ type: 'paragraph', text: 'tab child at col 4' }] }]
              }
            ]
          },
          { blocks: [{ type: 'paragraph', text: 'spaced sibling' }] }
        ]
      },
      {
        type: 'list',
        items: [
          {
            blocks: [
              { type: 'paragraph', text: 'gap parent' },
              { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: 'gap tab child' }] }] }
            ]
          },
          { blocks: [{ type: 'paragraph', text: 'after' }] }
        ]
      }
    ])
  })

  it('handles 100k inline code spans without RangeError, picks sentinels in O(n), and enforces 32 KB UTF-8 including URLs', () => {
    // 100,000 inline code spans (400 KB raw < 512 KB raw cap) must not throw RangeError when expanding.
    const manyCodeSpans = `# Many\n\n${'`a` '.repeat(100_000)}`
    expect(evaluateTelegramRichMessage(manyCodeSpans)).toEqual({
      useRich: false,
      reason: 'exceeds_char_limit'
    })

    // Thousands of distinct literal sentinel candidates in one inline run still pick an unused tag in O(n).
    const literalSentinels = Array.from({ length: 2000 }, (_, i) => `\uE000${i + 1}:`).join('')
    const sentinelTable = `| A | B |\n| --- | --- |\n| \`ok\` | ${literalSentinels} |`
    const sentinelDecision = evaluateTelegramRichMessage(sentinelTable)
    expect(sentinelDecision.useRich).toBe(true)
    if (sentinelDecision.useRich) {
      const tbl = sentinelDecision.richMessage.blocks[0]
      expect(tbl?.type).toBe('table')
      if (tbl?.type === 'table') {
        expect(tbl.cells[1]?.[0]?.text).toEqual({ type: 'code', text: 'ok' })
        expect(tbl.cells[1]?.[1]?.text).toBe(literalSentinels)
      }
    }

    // 12,000 3-byte CJK chars = 12,000 UTF-16 code units (< 32,768) but 36,000 UTF-8 bytes (> 32 KB).
    const multibyte = `| K | V |\n| --- | --- |\n| x | ${'中'.repeat(12_000)} |`
    expect(multibyte.length).toBeLessThan(TELEGRAM_RICH_MAX_CHARS)
    expect(evaluateTelegramRichMessage(multibyte)).toEqual({
      useRich: false,
      reason: 'exceeds_char_limit'
    })

    // Tiny link label with a >32 KB destination URL must exceed the 32 KB UTF-8 budget.
    const longUrl = `| K | V |\n| --- | --- |\n| x | [go](https://example.com/${'a'.repeat(33_000)}) |`
    expect(evaluateTelegramRichMessage(longUrl)).toEqual({
      useRich: false,
      reason: 'exceeds_char_limit'
    })
  })

  it('preserves adjacent emphasis (**bold**_italic_ and **bold***italic*) with the cursor scanner', () => {
    const md =
      '| Case | Rendered |\n| --- | --- |\n| under | **bold**_italic_ |\n| star | **bold***italic* |'
    const rich = buildTelegramRichMessage(md)
    expect(rich?.blocks[0]).toMatchObject({
      type: 'table',
      cells: [
        [
          { text: 'Case', is_header: true },
          { text: 'Rendered', is_header: true }
        ],
        [
          { text: 'under' },
          {
            text: [
              { type: 'bold', text: 'bold' },
              { type: 'italic', text: 'italic' }
            ]
          }
        ],
        [
          { text: 'star' },
          {
            text: [
              { type: 'bold', text: 'bold' },
              { type: 'italic', text: 'italic' }
            ]
          }
        ]
      ]
    })
  })

  it('accepts single-column GFM tables while keeping delimiter and width checks', () => {
    const decision = evaluateTelegramRichMessage('| Key |\n| --- |\n| Value |')
    expect(decision.useRich).toBe(true)
    if (decision.useRich) {
      expect(decision.reason).toBe('table')
      expect(decision.richMessage.blocks).toEqual([
        {
          type: 'table',
          is_bordered: true,
          is_striped: true,
          cells: [
            [{ text: 'Key', is_header: true, align: 'left', valign: 'middle' }],
            [{ text: 'Value', align: 'left', valign: 'middle' }]
          ]
        }
      ])
    }
    expect(shouldSendRichMessage('| Key |\n| --- | --- |\n| Value |')).toBe(false)
    expect(shouldSendRichMessage('Key\n---\nValue')).toBe(false)
  })

  it('bails out of oversized sparse tables before allocating the full cell grid', () => {
    const sparseLines = [
      '| A | B |',
      '| --- | --- |',
      ...Array.from({ length: 20_000 }, () => '| | |')
    ]
    expect(readMarkdownTableBlock(sparseLines, 0)).toEqual({
      kind: 'over_budget',
      nextLine: sparseLines.length
    })
    expect(evaluateTelegramRichMessage(sparseLines.join('\n'))).toEqual({
      useRich: false,
      reason: 'exceeds_block_limit'
    })

    const withinBudget = [
      '| A | B |',
      '| --- | --- |',
      ...Array.from({ length: TELEGRAM_RICH_MAX_TABLE_BODY_ROWS }, (_, i) => `| row${i} | |`)
    ].join('\n')
    const withinDecision = evaluateTelegramRichMessage(withinBudget)
    expect(withinDecision.useRich).toBe(true)
    if (withinDecision.useRich) {
      expect(withinDecision.richMessage.blocks[0]).toMatchObject({ type: 'table' })
    }
  })

  it('bounds fenced code blocks inside list items so dedented siblings stay in the outer list', () => {
    const md = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '- parent',
      '  ```txt',
      '  log',
      '- sibling'
    ].join('\n')
    expect(buildTelegramRichMessage(md)?.blocks.slice(1)).toEqual([
      {
        type: 'list',
        items: [
          {
            blocks: [
              { type: 'paragraph', text: 'parent' },
              { type: 'pre', text: 'log', language: 'txt' }
            ]
          },
          { blocks: [{ type: 'paragraph', text: 'sibling' }] }
        ]
      }
    ])
  })

  it('keeps long numeric prefixes as literal text instead of rounding ordered-list values', () => {
    const md = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '- before',
      '',
      '9007199254740993. Commit ID'
    ].join('\n')
    expect(buildTelegramRichMessage(md)?.blocks.slice(1)).toEqual([
      { type: 'list', items: [{ blocks: [{ type: 'paragraph', text: 'before' }] }] },
      { type: 'paragraph', text: '9007199254740993. Commit ID' }
    ])
  })

  it('keeps blank-separated indented paragraphs inside list items and dedented ones outside', () => {
    const md = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '- parent',
      '',
      '  second paragraph',
      '- sibling',
      '',
      'dedented paragraph'
    ].join('\n')
    expect(buildTelegramRichMessage(md)?.blocks.slice(1)).toEqual([
      {
        type: 'list',
        items: [
          {
            blocks: [
              { type: 'paragraph', text: 'parent' },
              { type: 'paragraph', text: 'second paragraph' }
            ]
          },
          { blocks: [{ type: 'paragraph', text: 'sibling' }] }
        ]
      },
      { type: 'paragraph', text: 'dedented paragraph' }
    ])
  })
})
