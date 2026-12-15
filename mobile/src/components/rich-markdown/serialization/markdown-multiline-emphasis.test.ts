// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { openEditorSurface as surface } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

describe('emphasis across a wrapped line break', () => {
  it('renders single-delimiter emphasis that spans a paragraph line break', () => {
    for (const [source, saved] of [
      ['*the\nrelease*', '*the\nrelease*'],
      ['_the\nrelease_', '*the\nrelease*']
    ] as const) {
      const { scope, html } = surface(source)
      expect(html, source).toBe('<p><em>the<br>release</em></p>')
      expect(currentMarkdown(scope), source).toBe(saved)
    }
  })
})
