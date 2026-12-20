import { expect, it } from 'vitest'
import { protectMobileMarkdownVisualLines } from './mobile-markdown-visual-lines'

it('protects only top-level visuals within the shared webhook and visual limit', () => {
  const text =
    '- item\n  ::orca-visual{file="nested.html"}\n\n' +
    '::orca-webhook{hook="wh_0123456789abcdef"}\n'.repeat(7) +
    '::orca-visual{file="chart.html"}\n::orca-visual{file="excess.html"}'
  const result = protectMobileMarkdownVisualLines(text)
  expect(result.directives).toEqual([{ file: 'chart.html', title: null }])
  expect(result.text).toContain('  ::orca-visual{file="nested.html"}')
  expect(result.text).toContain('::orca-visual{file="excess.html"}')
})
