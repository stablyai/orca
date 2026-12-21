import { describe, expect, it } from 'vitest'
import { markdownTokens } from '../parsing/mobile-markdown-tree'

function inlineMath(source: string): string[] {
  return markdownTokens(source, { chatMath: true }).flatMap((token) =>
    (token.children ?? [])
      .filter((child) => child.type === 'math_inline')
      .map((child) => child.content)
  )
}

describe('mobile inline math dollar delimiters', () => {
  it.each([
    [
      String.raw`max KKT $4.3 \times 10^{-8}$, Li residual $1.5 \times 10^{-14}$ mol/L`,
      [String.raw`4.3 \times 10^{-8}`, String.raw`1.5 \times 10^{-14}`]
    ],
    ['$5 and $10', []],
    ['$5 for x_1 and ($y$)', ['y']],
    ['Pay $5,000 now, was 6,000$', []],
    ['Updated routes/users.$userId.tsx and routes/($locale).$handle.tsx with $x/y$.', ['x/y']]
  ])('%s', (source, expected) => {
    expect(inlineMath(source)).toEqual(expected)
  })
})
