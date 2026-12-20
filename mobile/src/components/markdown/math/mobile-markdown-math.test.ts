import { describe, expect, it } from 'vitest'
import { markdownTokens } from '../parsing/mobile-markdown-tree'

function inlineMath(source: string): string[] {
  return markdownTokens(source, { chatMath: true }).flatMap((token) =>
    (token.children ?? [])
      .filter((child) => child.type === 'math_inline')
      .map((child) => child.content)
  )
}

describe('mobile inline math beside currency', () => {
  it.each([
    [
      String.raw`max KKT $4.3 \times 10^{-8}$, Li residual $1.5 \times 10^{-14}$ mol/L`,
      [String.raw`4.3 \times 10^{-8}`, String.raw`1.5 \times 10^{-14}`]
    ],
    ['$5 and $10', []],
    ['$5 for x_1 and ($y$)', ['y']],
    ['Pay $5,000 now, was 6,000$', []],
    [
      'Updated [users.$userId.tsx:42](file:///Users/dev/my-app/src/routes/_authenticated/users.$userId.tsx#L42).',
      []
    ],
    ['Updated src/routes/users.$userId.tsx and src/routes/posts.$postId.tsx.', []],
    ['$x$ and users.$userId.tsx', ['x']]
  ])('%s', (source, expected) => {
    expect(inlineMath(source)).toEqual(expected)
  })
})
