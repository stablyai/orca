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

it('keeps code copied from a linked code block as written', () => {
  expect(
    withPastedLinks(
      'Call Copy:\nfunc Copy(dst Writer, src Reader) error',
      '<p>Call <a href="https://example.org/copy">Copy</a>:</p><pre>func Copy(dst <a href="https://example.org/writer">Writer</a>, src <a href="https://example.org/reader">Reader</a>) error</pre>'
    )
  ).toBe('Call [Copy](https://example.org/copy):\nfunc Copy(dst Writer, src Reader) error')
})
