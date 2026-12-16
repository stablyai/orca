import { describe, expect, it } from 'vitest'
import { TelegramApiError } from './telegram-api-types'
import {
  buildTelegramRichMessage,
  evaluateTelegramRichMessage,
  shouldFallbackFromRichMessageError,
  shouldSendRichMessage,
  TELEGRAM_RICH_COLLAPSIBLE_CODE_MIN_LINES,
  TELEGRAM_RICH_COLLAPSIBLE_QUOTE_MIN_LINES,
  TELEGRAM_RICH_MAX_BLOCKS,
  TELEGRAM_RICH_MAX_CHARS,
  TELEGRAM_RICH_MAX_TABLE_COLUMNS
} from './telegram-rich-format'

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
  })

  it('handles escaped pipes, nested inline code/links, unsafe schemes, lists, headings, and dividers', () => {
    const md = [
      '# Release Report',
      '',
      'Math stays literal: 2 * 3 * 4, foo_bar_baz, *.ts.',
      'Check ***all*** ~~old~~ [run `` `cmd` ``](https://example.com/path_(1)) and [bad](javascript:alert(1)).',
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
          ' and bad (javascript:alert(1)).'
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
    expect(shouldFallbackFromRichMessageError(apiErr(501, 'Not Implemented'))).toBe(true)

    expect(shouldFallbackFromRichMessageError(apiErr(429, 'Too Many Requests'))).toBe(false)
    expect(shouldFallbackFromRichMessageError(apiErr(401, 'Unauthorized'))).toBe(false)
    expect(shouldFallbackFromRichMessageError(apiErr(0, 'socket hang up', 'network'))).toBe(false)
    expect(shouldFallbackFromRichMessageError(new Error('unexpected'))).toBe(false)
  })
})
