// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { withPastedLinks } from './native-chat-pasted-links'

it('keeps each link on its own occurrence of a repeated label', () => {
  expect(
    withPastedLinks(
      '请看文档或 文档',
      '请看<a href="https://example.org/a">文档</a>或 <a href="https://example.org/b">文档</a>'
    )
  ).toBe('请看[文档](https://example.org/a)或 [文档](https://example.org/b)')
  expect(
    withPastedLinks(
      'Read docs then docs',
      'Read docs then <a href="https://example.org/new">docs</a>'
    )
  ).toBe('Read docs then [docs](https://example.org/new)')
})

it('accounts for list markers and hidden text when locating repeated labels', () => {
  expect(
    withPastedLinks(
      '1. Read docs\n2. docs',
      '<ol><li>Read docs</li><li><a href="https://example.org/new">docs</a></li></ol>'
    )
  ).toBe('1. Read docs\n2. [docs](https://example.org/new)')
  expect(
    withPastedLinks(
      'Read docs then docs',
      '<span style="display:none">Copy</span>Read docs then <a href="https://example.org/new">docs</a>'
    )
  ).toBe('Read docs then [docs](https://example.org/new)')
})

it('falls back to the first whole-word match when the clipboard formats disagree', () => {
  expect(
    withPastedLinks(
      'Read docs then docs',
      '<button>Copy</button>Read docs then <a href="https://example.org/new">docs</a>'
    )
  ).toBe('Read [docs](https://example.org/new) then docs')
})

it('keeps exact offsets when the formats only disagree after the last link', () => {
  expect(
    withPastedLinks(
      'Read docs then docs',
      'Read docs then <a href="https://example.org/new">docs</a><button>Copy</button>'
    )
  ).toBe('Read docs then [docs](https://example.org/new)')
})
