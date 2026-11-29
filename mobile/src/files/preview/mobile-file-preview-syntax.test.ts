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
