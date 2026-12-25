import { describe, expect, it } from 'vitest'
import { buildMarkdownHeadingSections } from './markdown-heading-outline'

describe('buildMarkdownHeadingSections', () => {
  it('lists underlined version and bold headings, but not the same text inside a list or quote', () => {
    const sections = buildMarkdownHeadingSections([
      '1.2.3',
      '-----',
      '**Breaking changes**',
      '---',
      '',
      '1. Install version',
      '1.2.3',
      '---',
      '1. Install version',
      '',
      '   1.2.3',
      '---',
      '> Rollout notes',
      '**Breaking changes**',
      '---',
      '',
      '* * *',
      '---'
    ])

    expect(sections.map(({ title, startLine, endLine }) => [title, startLine, endLine])).toEqual([
      ['1.2.3', 1, 2],
      ['**Breaking changes**', 3, 18]
    ])
  })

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

  it('keeps commented headings out of the outline and preserves the surrounding section', () => {
    const sections = buildMarkdownHeadingSections([
      '# Release notes',
      '<!-- Next release',
      '## Draft features',
      'Work in progress',
      '----------------',
      '-->',
      '```html',
      '<!-- literal example',
      '```',
      '## Version 1.0'
    ])

    expect(sections).toEqual([
      {
        level: 1,
        title: 'Release notes',
        startLine: 1,
        headingEndLine: 1,
        endLine: 10,
        children: [
          {
            level: 2,
            title: 'Version 1.0',
            startLine: 10,
            headingEndLine: 10,
            endLine: 10,
            children: []
          }
        ]
      }
    ])
  })

  it('resumes scanning right after a single-line comment', () => {
    const sections = buildMarkdownHeadingSections(['<!-- note -->', '# Visible', 'Text'])

    expect(sections).toEqual([
      { level: 1, title: 'Visible', startLine: 2, headingEndLine: 2, endLine: 3, children: [] }
    ])
  })

  it('keeps literal text in raw HTML blocks out of the outline until the block closes', () => {
    const sections = buildMarkdownHeadingSections([
      '## Guide',
      '',
      '<pre>',
      '',
      '1.2.3',
      '-----',
      '```',
      '<!-- literal',
      '# comment',
      '</pre>',
      '<PRE class="x">one line</PRE>',
      '### Usage',
      '<prefix>',
      '',
      '## Next'
    ])

    expect(
      sections.map(({ title, startLine, endLine, children }) => [
        title,
        startLine,
        endLine,
        children.map((child) => child.title)
      ])
    ).toEqual([
      ['Guide', 1, 14, ['Usage']],
      ['Next', 15, 15, []]
    ])
  })

  it('keeps headings after JSX and other tags that never close', () => {
    const sections = buildMarkdownHeadingSections([
      '# Intro',
      '<Textarea placeholder="x" />',
      '# Usage',
      '<script src="a" />',
      '# API',
      '<script',
      '  src="b"',
      '/>',
      '# Props',
      '<script>',
      '# literal',
      '</script>',
      '<Script>',
      '# Variants',
      '</Script>',
      '<pre>',
      '# Unclosed'
    ])

    expect(sections.map(({ title }) => title)).toEqual([
      'Intro',
      'Usage',
      'API',
      'Props',
      'Variants',
      'Unclosed'
    ])
  })

  it('keeps headings when a closing tag appears in an example after a self-closing tag', () => {
    const sections = buildMarkdownHeadingSections([
      '<script src="a" />',
      '# Install',
      '```html',
      '</script>',
      '```',
      '# Usage',
      '<textarea',
      '  onChange={(e) => set(e)}',
      '/>',
      '# Props',
      'End with `</textarea>`.',
      '# API',
      '<pre title="a/>b">',
      '# literal',
      '</pre>',
      '# Notes',
      '<script src=https://example.com/>',
      '# literal',
      '</script>',
      '# License',
      '<script src= https://example.com/>',
      '# literal',
      '</script>',
      `<pre title="${'a'.repeat(100_001)}`,
      '">',
      '# literal',
      '"/> </pre>',
      '# Contact'
    ])

    expect(sections.map(({ title }) => title)).toEqual([
      'Install',
      'Usage',
      'Props',
      'API',
      'Notes',
      'License',
      'Contact'
    ])
  })
})
