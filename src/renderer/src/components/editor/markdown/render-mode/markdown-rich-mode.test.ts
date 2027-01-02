// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { getMarkdownRichModeUnsupportedReason, stripMarkdownCode } from './markdown-rich-mode'

describe('stripMarkdownCode with indented fenced code blocks in lists', () => {
  it('strips HTML inside a 6-space indented fenced code block in a nested list', () => {
    const markdown = [
      '- item',
      '  - sub item',
      '',
      '      ```html',
      '      <a href="x">y</a>',
      '      ```',
      '',
      '  - next sub item'
    ].join('\n')

    const stripped = stripMarkdownCode(markdown)
    expect(stripped).not.toContain('<a href="x">y</a>')
    expect(stripped).toContain('- next sub item')
  })

  it('allows large (>50 KB) markdown with HTML inside an indented fenced code block in a list', () => {
    const listBlock = [
      '- item',
      '  - sub item',
      '',
      '      ```html',
      '      <a href="x">y</a>',
      '      ```',
      '',
      '  - next sub item',
      ''
    ].join('\n')
    const padding = 'Plain paragraph text to exceed the 50 KB rich mode round-trip cap.\n\n'.repeat(
      900
    )
    const markdown = listBlock + padding

    expect(markdown.length).toBeGreaterThan(50_000)
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()
  })

  it('strips HTML inside a tilde-fenced code block indented in a list item', () => {
    const markdown = [
      '1. ordered item',
      '',
      '   ~~~html',
      '   <div>hello</div>',
      '   ~~~',
      '',
      '   after fence'
    ].join('\n')

    const stripped = stripMarkdownCode(markdown)
    expect(stripped).not.toContain('<div>hello</div>')
    expect(stripped).toContain('after fence')
  })

  it('keeps real HTML after a closed indented fenced code block in a list', () => {
    const markdown = [
      '- item',
      '  - sub item',
      '',
      '      ```html',
      '      <a href="inside">inside</a>',
      '      ```',
      '',
      '  - <span class="outside">outside</span>'
    ].join('\n')

    const stripped = stripMarkdownCode(markdown)
    expect(stripped).not.toContain('<a href="inside">inside</a>')
    expect(stripped).toContain('<span class="outside">outside</span>')
  })

  it('does not treat a top-level 4-space indented backtick line as a fenced code block', () => {
    const markdown = [
      'Plain paragraph',
      '',
      '    ```html',
      '    <a href="x">y</a>',
      '    ```'
    ].join('\n')

    const stripped = stripMarkdownCode(markdown)
    expect(stripped).toContain('<a href="x">y</a>')
  })
})
