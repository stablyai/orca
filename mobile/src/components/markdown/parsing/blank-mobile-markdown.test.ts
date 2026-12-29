import { describe, expect, it } from 'vitest'
import { botGroupDraftAudience } from '../../../../../src/shared/bots/groups/bot-group-mentions'
import {
  blankMentionCodeBlocks,
  botGroupMentionDisplayText
} from '../../../../../src/shared/bots/groups/bot-group-mention-prose'
import { removedGroupMentionSpaces } from '../../../../../src/shared/bots/groups/bot-group-mention-spaces'
import { findMobileMarkdownCodeBlocks } from './blank-mobile-markdown'

const bots = [
  { id: 'bot-alice', name: 'Alice' },
  { id: 'bot-bob', name: 'Bob' },
  { id: 'bot-carol', name: 'Carol' }
]
const members = bots.map((bot) => ({ botId: bot.id, sessionId: `session-${bot.id}` }))
const allRoom = { members, replyMode: { kind: 'all' as const } }
const mentionsRoom = { members, replyMode: { kind: 'mentions' as const } }

describe('findMobileMarkdownCodeBlocks', () => {
  it('blanks fenced and indented code blocks while keeping UTF-16 offsets, BOM, and CR/CRLF', () => {
    const sample =
      '@Bob check\r\n```js\r\nconst fence = "```";\r\n// @everyone hi\r\n```\r\n\r\n    @Alice\r\n@Carol'
    const blanked = blankMentionCodeBlocks(sample, findMobileMarkdownCodeBlocks)
    expect(blanked).toHaveLength(sample.length)
    expect(blanked.indexOf('@Carol')).toBe(sample.indexOf('@Carol'))
    expect(blanked).not.toContain('@everyone')
    expect(blanked).not.toContain('@Alice')

    const bomSample = '\uFEFF```js\n@everyone\n```\n@Bob'
    const bomBlanked = blankMentionCodeBlocks(bomSample, findMobileMarkdownCodeBlocks)
    expect(bomBlanked).toHaveLength(bomSample.length)
    expect(bomBlanked.indexOf('@Bob')).toBe(bomSample.indexOf('@Bob'))
    expect(bomBlanked).not.toContain('@everyone')

    const crSample = 'Example:\r\r    @everyone\r@Bob check'
    const crBlanked = blankMentionCodeBlocks(crSample, findMobileMarkdownCodeBlocks)
    expect(crBlanked).toHaveLength(crSample.length)
    expect(crBlanked.indexOf('@Bob')).toBe(crSample.indexOf('@Bob'))
    expect(crBlanked).not.toContain('@everyone')
  })

  it('matches host routing on #92600, #92613, ordinary quotes/inline rules, and HTML blocks', () => {
    const cases: [draft: string, expected: string[]][] = [
      [
        '@Bob please check this sample\n```js\nconst fence = "```";\n// @everyone hi\n```',
        ['bot-bob']
      ],
      ['```js\n// ```\n```\n@Bob check', ['bot-bob']],
      ['Fix this ```def f():\n    x = 1\n\n    return x```\n\n@Alice please', ['bot-alice']],
      ['> the build is red\n@Alice please look', ['bot-alice']],
      ['~~~ @Bob ~~~\n@Alice go', ['bot-alice']],
      ['it`s broken @Alice\nisn`t it', ['bot-alice']],
      ['- > log line\n@Alice check', ['bot-alice']],
      // HTML-block parity with host (remark-parse) and mobile renderer (html: true):
      ['<div>\n```\n\n@Bob\n\n```\n\n@Alice go', ['bot-bob']],
      ['<pre>\n\n    @Alice\n</pre>', ['bot-alice']]
    ]
    for (const [draft, ids] of cases) {
      for (const room of [allRoom, mentionsRoom]) {
        expect(
          botGroupDraftAudience(draft, room, bots, findMobileMarkdownCodeBlocks),
          draft
        ).toEqual({ ids, addressed: true })
      }
    }
    // Blockquote HTML block ends before 4-space indented code, matching host delivery.
    expect(
      botGroupDraftAudience('> <div>\n    @Alice', mentionsRoom, bots, findMobileMarkdownCodeBlocks)
    ).toEqual({ ids: [], addressed: false })
  })

  it('keeps list prefixes before code blocks so later unknown mentions stay non-leading', () => {
    expect(
      botGroupDraftAudience(
        '- ```js\n  hello\n  ```\n@unknown please check',
        mentionsRoom,
        bots,
        findMobileMarkdownCodeBlocks
      )
    ).toEqual({ ids: [], addressed: false })
  })

  it('handles display tabs and removedGroupMentionSpaces without mutating tabs inside fences', () => {
    expect(
      botGroupMentionDisplayText('```js\n// ```\n```\n@Bob\tcheck', findMobileMarkdownCodeBlocks)
    ).toBe('```js\n// ```\n```\n@Bob check')
    const names = [{ name: 'Alice' }, { name: 'Bob' }]
    expect(
      removedGroupMentionSpaces(
        'x```\n\t@Alice',
        '```\n\t@Alice',
        0,
        findMobileMarkdownCodeBlocks,
        names
      )
    ).toBeNull()
  })
})
