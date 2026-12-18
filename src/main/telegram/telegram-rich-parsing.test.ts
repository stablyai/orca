import { describe, expect, it } from 'vitest'
import { isFenceOpener } from './telegram-markdown-code'
import { buildTelegramRichMessage, evaluateTelegramRichMessage } from './telegram-rich-format'

describe('telegram rich parsing edge cases', () => {
  it('uses a line-only fence opener predicate that respects minIndent and inline spans', () => {
    expect(isFenceOpener('```txt')).toBe(true)
    expect(isFenceOpener('    ```txt', { minIndent: 4 })).toBe(true)
    expect(isFenceOpener(' ```txt', { minIndent: 4 })).toBe(false)
    expect(isFenceOpener('```value``` | Ready')).toBe(false)

    const sections = Array.from(
      { length: 1200 },
      (_, i) => `- item ${i}\n\n  \`\`\`txt\n  unclosed ${i}`
    )
    const md = ['| K | V |', '| --- | --- |', '| a | b |', '', ...sections].join('\n')
    const rich = buildTelegramRichMessage(md)
    expect(rich).toBeNull()
    expect(evaluateTelegramRichMessage(md)).toEqual({
      useRich: false,
      reason: 'exceeds_block_limit'
    })
  })

  it('rejects under-indented fence openers relative to list item content columns', () => {
    const md = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '123. Parent',
      '',
      ' ```txt',
      ' underindented',
      ' ```'
    ].join('\n')
    expect(buildTelegramRichMessage(md)?.blocks.slice(1)).toEqual([
      {
        type: 'list',
        items: [
          {
            blocks: [{ type: 'paragraph', text: 'Parent' }],
            value: 123,
            type: '1'
          }
        ]
      },
      { type: 'pre', text: 'underindented', language: 'txt' }
    ])

    const immediate = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '123. Parent',
      ' ```txt',
      ' underindented',
      ' ```'
    ].join('\n')
    expect(buildTelegramRichMessage(immediate)?.blocks.slice(1)).toEqual(
      buildTelegramRichMessage(md)?.blocks.slice(1)
    )
  })

  it('strips TAB indentation from fenced code by column while preserving extra indentation', () => {
    const md = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '- parent',
      '\t```ts',
      '\tconst a = 1',
      '\t  indented',
      '\tconst b = 2',
      '\t```'
    ].join('\n')
    expect(buildTelegramRichMessage(md)?.blocks.slice(1)).toEqual([
      {
        type: 'list',
        items: [
          {
            blocks: [
              { type: 'paragraph', text: 'parent' },
              {
                type: 'pre',
                text: 'const a = 1\n  indented\nconst b = 2',
                language: 'ts'
              }
            ]
          }
        ]
      }
    ])
  })

  it('parses a fence opener on the list marker line while keeping ordinary item text as paragraphs', () => {
    const md = [
      '| K | V |',
      '| --- | --- |',
      '| a | b |',
      '',
      '- ```python',
      '  print("hi")',
      '  ```',
      '- ordinary',
      '- ```value``` inline'
    ].join('\n')
    expect(buildTelegramRichMessage(md)?.blocks.slice(1)).toEqual([
      {
        type: 'list',
        items: [
          {
            blocks: [{ type: 'pre', text: 'print("hi")', language: 'python' }]
          },
          { blocks: [{ type: 'paragraph', text: 'ordinary' }] },
          {
            blocks: [
              {
                type: 'paragraph',
                text: [{ type: 'code', text: 'value' }, ' inline']
              }
            ]
          }
        ]
      }
    ])
  })

  it('uses UTF-8 byte length for the 4 KB long structured reply threshold', () => {
    const cjk = `# Title\n\n${'中'.repeat(2000)}`
    expect(cjk.length).toBeLessThan(4096)
    expect(Buffer.byteLength(cjk, 'utf8')).toBeGreaterThan(4096)
    const decision = evaluateTelegramRichMessage(cjk)
    expect(decision.useRich).toBe(true)
    if (decision.useRich) {
      expect(decision.reason).toBe('long_structured_reply')
    }
  })

  it('recognizes 1) ordered lists and stops table bodies at them', () => {
    const md = ['| K | V |', '| --- | --- |', '| a | b |', '1) Verify | tomorrow', '2) Next'].join(
      '\n'
    )
    expect(buildTelegramRichMessage(md)?.blocks).toEqual([
      {
        type: 'table',
        is_bordered: true,
        is_striped: true,
        cells: [
          [
            { text: 'K', is_header: true, align: 'left', valign: 'middle' },
            { text: 'V', is_header: true, align: 'left', valign: 'middle' }
          ],
          [
            { text: 'a', align: 'left', valign: 'middle' },
            { text: 'b', align: 'left', valign: 'middle' }
          ]
        ]
      },
      {
        type: 'list',
        items: [
          {
            blocks: [{ type: 'paragraph', text: 'Verify | tomorrow' }],
            value: 1,
            type: '1'
          },
          { blocks: [{ type: 'paragraph', text: 'Next' }], value: 2, type: '1' }
        ]
      }
    ])
  })

  it('keeps inline code at a table row start and outer-pipe-less GFM data rows', () => {
    const inlineRow = '| K | V |\n| --- | --- |\n```value``` | Ready'
    const inlineDecision = evaluateTelegramRichMessage(inlineRow)
    expect(inlineDecision.useRich).toBe(true)
    if (inlineDecision.useRich) {
      expect(inlineDecision.richMessage.blocks[0]).toEqual({
        type: 'table',
        is_bordered: true,
        is_striped: true,
        cells: [
          [
            { text: 'K', is_header: true, align: 'left', valign: 'middle' },
            { text: 'V', is_header: true, align: 'left', valign: 'middle' }
          ],
          [
            {
              text: { type: 'code', text: 'value' },
              align: 'left',
              valign: 'middle'
            },
            { text: 'Ready', align: 'left', valign: 'middle' }
          ]
        ]
      })
    }

    const single = '| Key |\n| --- |\nValue'
    const singleDecision = evaluateTelegramRichMessage(single)
    expect(singleDecision.useRich).toBe(true)
    if (singleDecision.useRich) {
      expect(singleDecision.richMessage.blocks[0]).toEqual({
        type: 'table',
        is_bordered: true,
        is_striped: true,
        cells: [
          [{ text: 'Key', is_header: true, align: 'left', valign: 'middle' }],
          [{ text: 'Value', align: 'left', valign: 'middle' }]
        ]
      })
    }

    const withOutside = ['| Key |', '| --- |', 'Value', '', 'outside'].join('\n')
    const outsideDecision = evaluateTelegramRichMessage(withOutside)
    expect(outsideDecision.useRich).toBe(true)
    if (outsideDecision.useRich) {
      expect(outsideDecision.richMessage.blocks[1]).toEqual({
        type: 'paragraph',
        text: 'outside'
      })
    }
  })
})
