// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('an empty list item beside written ones', () => {
  it('stays a list item and saves as written', () => {
    for (const markdown of [
      '- a\n-\n- b',
      '- a\n- \n- b',
      '1. a\n2.\n3. c',
      '-\n- b',
      '-\n-\n- b',
      '- a\n  - b\n  -\n  - d',
      '> - a\n> -\n> - b'
    ]) {
      expect(currentMarkdown(surface(markdown).scope)).toBe(markdown)
    }
    // A marker with no sibling stays the text the author typed.
    expect(surface('2.').html).toBe('<p>2.</p>')
  })

  it('keeps the code block below an empty item after a blank line', () => {
    const markdown = '- a\n-\n\n    def f():\n        return 1'
    expect(currentMarkdown(surface(markdown).scope)).toBe(
      '- a\n\n-\n\n```\ndef f():\n    return 1\n```'
    )
  })
})
