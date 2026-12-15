// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { quietRichMarkdownEditorHost } from '../document/rich-markdown-editor-host.test-support'
import { createRichMarkdownEditorScope } from '../document/document-scope'
import { RICH_MARKDOWN_EDITOR_MARKUP } from '../document/document-markup'
import { currentMarkdown } from '../editing/editor-content'
import { startEditorSurface } from '../editing/editor-surface'
import { markdownToHtml } from './markdown-to-html'

function surface(markdown: string) {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const scope = createRichMarkdownEditorScope(quietRichMarkdownEditorHost())
  scope.editable = true
  startEditorSurface(scope)
  const editor = document.getElementById('editor')!
  editor.innerHTML = markdownToHtml(scope, markdown)
  return { scope, editor }
}

describe('an indented code block in a note', () => {
  const code = ['# install deps', '- not a list', 'x = a * b * c']

  it.each([
    ['four spaces', '    '],
    ['a tab', '\t']
  ])('reads lines indented by %s as code and saves them unchanged', (_name, indent) => {
    const { scope, editor } = surface(
      ['Run this:', '', ...code.map((line) => indent + line)].join('\n')
    )

    expect(editor.querySelector('pre')?.textContent).toBe(code.join('\n'))
    expect(editor.querySelector('h1, ul')).toBeNull()
    const saved = currentMarkdown(scope)
    expect(saved).toBe(['Run this:', '', '```', ...code, '```'].join('\n'))
    expect(surface(saved).editor.querySelector('h1, ul')).toBeNull()
  })

  // CommonMark: a tab after one to three spaces is one code indent; tabs after it stay in the code.
  it('reads a space-and-tab indent as one code indent', () => {
    const { editor } = surface('    a\n \t- literal\n  \t\tdeeper')

    expect(editor.querySelector('pre')?.textContent).toBe('a\n- literal\n\tdeeper')
    expect(editor.querySelector('ul')).toBeNull()
  })

  it('ends the code at its last code line, not at an indented blank after it', () => {
    const { editor } = surface('    a\n      \n    \nnext')

    expect(editor.querySelector('pre')?.textContent).toBe('a')
    expect(editor.querySelector('p')?.textContent).toBe('next')
  })

  it('keeps an indented blank line between code lines', () => {
    expect(surface('    a\n      \n    b').editor.querySelector('pre')?.textContent).toBe(
      'a\n  \nb'
    )
  })

  it('drops a partial indent from a blank line between code lines', () => {
    expect(surface('    a\n  \n    b').editor.querySelector('pre')?.textContent).toBe('a\n\nb')
  })

  // Only spaces and tabs make a blank line; an EM SPACE line is code and must survive a save.
  it('keeps a line of other Unicode whitespace as code', () => {
    const { scope, editor } = surface('    a\n    \u2003')

    expect(editor.querySelector('pre')?.textContent).toBe('a\n\u2003')
    expect(currentMarkdown(scope)).toBe('```\na\n\u2003\n```')
  })

  it('keeps an indented paragraph after a list item as text', () => {
    expect(surface('- a\n\n    more about a').editor.querySelector('pre')).toBeNull()
  })

  it('keeps an indented line right after a paragraph in that paragraph', () => {
    const { editor } = surface('Intro\n    more intro')

    expect(editor.querySelector('pre')).toBeNull()
    expect(editor.querySelector('p')?.textContent).toContain('more intro')
  })
})
