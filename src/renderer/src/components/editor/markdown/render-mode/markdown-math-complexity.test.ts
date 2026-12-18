import { describe, expect, it } from 'vitest'
import {
  MARKDOWN_RENDER_OVERRIDE_MAX_MATH_EXPRESSIONS,
  RICH_MARKDOWN_MAX_MATH_EXPRESSIONS
} from '../../../../../../shared/editor/markdown/rich-markdown-size-limit'
import { exceedsMarkdownMathExpressionLimit } from './markdown-math-complexity'
import {
  canRenderMarkdownAtSize,
  exceedsMarkdownRenderOverrideLimit,
  exceedsMarkdownRenderOverrideMathLimit,
  exceedsMarkdownRichModeMathLimit,
  exceedsMarkdownRichModeRenderLimit,
  exceedsMarkdownRichModeSizeLimit
} from './markdown-rich-size-limit'
import { getMarkdownRichModeEligibilityDecision } from './markdown-rich-mode'

function repeatInlineMath(count: number): string {
  return Array.from({ length: count }, (_, index) => `$x_${index}$`).join(' ')
}

function repeatBlockMath(count: number): string {
  return Array.from({ length: count }, (_, index) => `$$\nx_${index} = ${index}\n$$`).join('\n\n')
}

describe('exceedsMarkdownMathExpressionLimit', () => {
  it('returns false immediately for prose without dollar signs', () => {
    expect(exceedsMarkdownMathExpressionLimit('Plain markdown text.\n\nNo math here.', 0)).toBe(
      false
    )
  })

  it('enforces exact inline math boundaries', () => {
    expect(exceedsMarkdownMathExpressionLimit(repeatInlineMath(10), 10)).toBe(false)
    expect(exceedsMarkdownMathExpressionLimit(repeatInlineMath(11), 10)).toBe(true)
  })

  it('counts both multi-line and single-line display math blocks', () => {
    expect(exceedsMarkdownMathExpressionLimit(repeatBlockMath(5), 5)).toBe(false)
    expect(exceedsMarkdownMathExpressionLimit(repeatBlockMath(6), 5)).toBe(true)
    expect(exceedsMarkdownMathExpressionLimit('$$a$$ $$b$$ $$c$$', 2)).toBe(true)
    expect(exceedsMarkdownMathExpressionLimit('$$a$$ $$b$$', 2)).toBe(false)
  })

  it('ignores math delimiters inside fenced code blocks and inline code spans', () => {
    const fenced = ['```tex', repeatInlineMath(50), repeatBlockMath(10), '```'].join('\n')
    expect(exceedsMarkdownMathExpressionLimit(fenced, 0)).toBe(false)

    const inlineCode = Array.from({ length: 40 }, (_, index) => `\`$x_${index}$\``).join(' ')
    expect(exceedsMarkdownMathExpressionLimit(inlineCode, 0)).toBe(false)
  })

  it('ignores escaped dollars, currency amounts, and shell variables', () => {
    const prose = [
      Array.from({ length: 40 }, () => '\\$x\\$').join(' '),
      Array.from({ length: 40 }, (_, index) => `$${index + 1} for item ${index}`).join(' '),
      Array.from({ length: 40 }, () => '$HOME and $PATH').join('\n')
    ].join('\n')
    expect(exceedsMarkdownMathExpressionLimit(prose, 0)).toBe(false)
  })

  it('does not let an unclosed inline $$ swallow subsequent inline math', () => {
    const content = `Mention unclosed $$ here.\n\n${repeatInlineMath(12)}`
    expect(exceedsMarkdownMathExpressionLimit(content, 10)).toBe(true)
  })

  it('ignores YAML front matter dollars when counting body math', () => {
    const content = `---\nprice: "$a$ $b$ $c$"\n---\n\n$x$`
    expect(exceedsMarkdownMathExpressionLimit(content, 1)).toBe(false)
    expect(exceedsMarkdownMathExpressionLimit(content, 0)).toBe(true)
  })

  it('counts single-dollar inline math spanning soft line breaks within a paragraph', () => {
    const softBreak = '$x\n+y$\n\n'.repeat(11)
    expect(exceedsMarkdownMathExpressionLimit(softBreak, 10)).toBe(true)
    expect(exceedsMarkdownMathExpressionLimit(softBreak, 11)).toBe(false)
    // A blank line ends the paragraph, so unclosed dollars across paragraphs do not pair.
    expect(exceedsMarkdownMathExpressionLimit('$x\n\n+y$', 0)).toBe(false)
  })

  it('ignores math delimiters inside multiline inline code spans within a paragraph', () => {
    const multilineCode = [
      '`start $a$',
      ...Array.from({ length: 20 }, (_, i) => `$x_${i}$`),
      'end`'
    ].join('\n')
    expect(exceedsMarkdownMathExpressionLimit(multilineCode, 0)).toBe(false)
    // A list item ends the paragraph so an unclosed backtick does not hide later math.
    expect(exceedsMarkdownMathExpressionLimit('`unclosed $a$\n- item $b$', 1)).toBe(true)
  })

  it('counts display math blocks inside single, nested, and interrupted block quotes', () => {
    const quoted = Array.from({ length: 11 }, (_, i) => `> $$\n> x_${i}\n> $$`).join('\n\n')
    expect(exceedsMarkdownMathExpressionLimit(quoted, 10)).toBe(true)
    expect(exceedsMarkdownMathExpressionLimit(quoted, 11)).toBe(false)

    const nested = Array.from({ length: 6 }, (_, i) => `> > $$\n> > y_${i}\n> > $$`).join('\n\n')
    expect(exceedsMarkdownMathExpressionLimit(nested, 5)).toBe(true)
    expect(exceedsMarkdownMathExpressionLimit(nested, 6)).toBe(false)

    // Dropping below the blockquote depth closes the flow math block (no lazy continuation).
    const interrupted = '> $$\nx = 1\n> $$'
    expect(exceedsMarkdownMathExpressionLimit(interrupted, 1)).toBe(true)
    expect(exceedsMarkdownMathExpressionLimit(interrupted, 2)).toBe(false)
  })

  it('stays linear-time on decreasing unmatched dollar runs', () => {
    const adversarial = `a${Array.from({ length: 999 }, (_, i) => `${'$'.repeat(1000 - i)}x`).join('')}`
    const startedAt = performance.now()
    expect(exceedsMarkdownMathExpressionLimit(adversarial, 0)).toBe(false)
    expect(performance.now() - startedAt).toBeLessThan(100)
  })
})

describe('math-heavy markdown rich/preview render limits', () => {
  it('trips the soft render guard while staying well under the 600 KB byte cap', () => {
    const softExceeded = repeatInlineMath(RICH_MARKDOWN_MAX_MATH_EXPRESSIONS + 1)
    expect(exceedsMarkdownRichModeSizeLimit(softExceeded)).toBe(false)
    expect(exceedsMarkdownRichModeMathLimit(softExceeded)).toBe(true)
    expect(exceedsMarkdownRichModeRenderLimit(softExceeded)).toBe(true)
    expect(exceedsMarkdownRenderOverrideMathLimit(softExceeded)).toBe(false)
    expect(exceedsMarkdownRenderOverrideLimit(softExceeded)).toBe(false)
    expect(canRenderMarkdownAtSize(softExceeded, false)).toBe(false)
    expect(canRenderMarkdownAtSize(softExceeded, true)).toBe(true)
  })

  it('trips the hard override cap when math expressions exceed the override ceiling', () => {
    const hardExceeded = repeatInlineMath(MARKDOWN_RENDER_OVERRIDE_MAX_MATH_EXPRESSIONS + 1)
    expect(exceedsMarkdownRichModeSizeLimit(hardExceeded)).toBe(false)
    expect(exceedsMarkdownRenderOverrideMathLimit(hardExceeded)).toBe(true)
    expect(exceedsMarkdownRenderOverrideLimit(hardExceeded)).toBe(true)
    expect(canRenderMarkdownAtSize(hardExceeded, true)).toBe(false)
    expect(
      getMarkdownRichModeEligibilityDecision({ content: hardExceeded, sizeOverridden: true })
    ).toEqual({
      exceedsSizeLimit: true,
      unsupportedReason: null
    })
  })
})
