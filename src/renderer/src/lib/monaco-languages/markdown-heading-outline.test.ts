import { describe, expect, it } from 'vitest'
import { buildMarkdownHeadingSections } from './markdown-heading-outline'

describe('buildMarkdownHeadingSections', () => {
  it('does not treat inline triple-backtick code spans as opening a fenced code block', () => {
    const sections = buildMarkdownHeadingSections([
      '# Intro',
      '```inline code```',
      '',
      '## Next Section',
      '````nested inline````',
      '',
      '## Final Section'
    ])

    expect(sections).toEqual([
      {
        level: 1,
        title: 'Intro',
        startLine: 1,
        headingEndLine: 1,
        endLine: 7,
        children: [
          {
            level: 2,
            title: 'Next Section',
            startLine: 4,
            headingEndLine: 4,
            endLine: 6,
            children: []
          },
          {
            level: 2,
            title: 'Final Section',
            startLine: 7,
            headingEndLine: 7,
            endLine: 7,
            children: []
          }
        ]
      }
    ])
  })

  it('still ignores headings inside valid backtick and tilde code fences', () => {
    const sections = buildMarkdownHeadingSections([
      '# Top',
      '```ts',
      '# Not a heading',
      '```',
      '~~~info`with`backticks',
      '## Also not a heading',
      '~~~',
      '## Real Heading'
    ])

    expect(sections).toEqual([
      {
        level: 1,
        title: 'Top',
        startLine: 1,
        headingEndLine: 1,
        endLine: 8,
        children: [
          {
            level: 2,
            title: 'Real Heading',
            startLine: 8,
            headingEndLine: 8,
            endLine: 8,
            children: []
          }
        ]
      }
    ])
  })
})
