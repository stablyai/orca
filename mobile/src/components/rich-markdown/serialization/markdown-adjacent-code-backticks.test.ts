// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('literal backticks beside inline code', () => {
  const cases: [string, string][] = [
    ['before code', '&#96;`x`'],
    ['after code', '`x`&#96;'],
    ['around code', '&#96;&#96;`x`&#96;&#96;']
  ]
  it.each(cases)('keeps a literal backtick %s through saves', (_where, markdown) => {
    const first = surface(markdown)
    expect(first.editor.querySelector('code')?.textContent).toBe('x')

    const saved = currentMarkdown(first.scope)
    expect(saved).toBe(markdown)
    const reopened = surface(saved)
    expect(reopened.editor.querySelector('code')?.textContent).toBe('x')
    expect(reopened.editor.textContent).toBe(first.editor.textContent)
    expect(currentMarkdown(reopened.scope)).toBe(saved)
  })

  it('keeps code formatting beside a typed literal backtick on save and reopen', () => {
    const { scope, editor } = surface('')
    editor.innerHTML = '<p>`<code>x</code></p>'

    const saved = currentMarkdown(scope)
    expect(saved).toBe('&#96;`x`')
    const reopened = surface(saved)
    expect(reopened.editor.querySelector('code')?.textContent).toBe('x')
    expect(reopened.editor.textContent).toBe('`x')
  })
})
