import { describe, expect, it } from 'vitest'
import { renderIpynbLatexHtml, unwrapIpynbLatex } from './ipynb-latex'

describe('ipynb-latex', () => {
  it('unwraps a single outer delimiter pair and preserves multi-expression payloads', () => {
    expect(unwrapIpynbLatex('  $$\\frac{x^2 + 1}{2}$$  ')).toEqual({
      tex: '\\frac{x^2 + 1}{2}',
      displayMode: true
    })
    expect(unwrapIpynbLatex('\\[a + b\\]')).toEqual({ tex: 'a + b', displayMode: true })
    expect(unwrapIpynbLatex('\\(a + b\\)')).toEqual({ tex: 'a + b', displayMode: false })
    expect(unwrapIpynbLatex('$\\displaystyle x + \\$1$')).toEqual({
      tex: '\\displaystyle x + \\$1',
      displayMode: false
    })
    expect(unwrapIpynbLatex('$a$ + $b$')).toEqual({ tex: '$a$ + $b$', displayMode: true })
    expect(unwrapIpynbLatex('$$a$$ + $$b$$')).toEqual({ tex: '$$a$$ + $$b$$', displayMode: true })
    expect(unwrapIpynbLatex('x^2 + y^2')).toEqual({ tex: 'x^2 + y^2', displayMode: true })
  })

  it('renders valid math via KaTeX, keeps untrusted links inert, and returns null on invalid TeX', () => {
    const rendered = renderIpynbLatexHtml('$$\\frac{x^2 + 1}{2}$$')
    expect(rendered).toContain('katex-display')
    expect(rendered).not.toBeNull()

    const unsafe = renderIpynbLatexHtml('\\href{javascript:alert(1)}{click}')
    expect(unsafe === null || !unsafe.includes('href=')).toBe(true)

    expect(renderIpynbLatexHtml('$a$ + $b$')).toBeNull()
    expect(renderIpynbLatexHtml('\\frac{1}{')).toBeNull()
    expect(renderIpynbLatexHtml('   ')).toBeNull()
  })
})
