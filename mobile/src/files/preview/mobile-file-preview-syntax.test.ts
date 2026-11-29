import { expect, it } from 'vitest'
import {
  highlightMobileFilePreview,
  mobileFilePreviewSyntaxSegments
} from './mobile-file-preview-syntax'

it('retains lexer context across a long comment when projecting a visible source window', () => {
  const prefix = '/* comment\n' + 'return 2;\n'.repeat(100)
  const code = prefix + 'return 3;\n*/ const target = 42;'
  const syntax = highlightMobileFilePreview(code, 'typescript')

  expect(mobileFilePreviewSyntaxSegments(syntax, code, prefix.length, code.length)).toEqual([
    { kind: 'comment', text: 'return 3;\n*/' },
    { kind: 'plain', text: ' ' },
    { kind: 'keyword', text: 'const' },
    { kind: 'plain', text: ' target = ' },
    { kind: 'number', text: '42' },
    { kind: 'plain', text: ';' }
  ])
})

it('highlights a bounded prefix of a single-line file that exceeds the character budget without splitting surrogate pairs', () => {
  const lead = 'const n = 42;'
  const pad = ' '.repeat(48_000 - lead.length - 1)
  const code = lead + pad + '🐈' + ' const tail = 1;'
  const syntax = highlightMobileFilePreview(code, 'typescript')
  const segments = mobileFilePreviewSyntaxSegments(syntax, code, 0, lead.length)

  expect(segments).toEqual([
    { kind: 'keyword', text: 'const' },
    { kind: 'plain', text: ' n = ' },
    { kind: 'number', text: '42' },
    { kind: 'plain', text: ';' }
  ])
  expect(syntax.at(-1)?.end).toBe(47_999)
})
