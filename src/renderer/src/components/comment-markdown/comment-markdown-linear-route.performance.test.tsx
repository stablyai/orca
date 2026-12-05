// @vitest-environment happy-dom
import * as wordsNoMath from '@pierre/words/no-math'
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import CommentMarkdown from './CommentMarkdown'
import { splitMarkdownTopLevelBlocks } from './markdown-top-level-blocks'
import { LINEAR_PARSE_MIN_CHARS } from '../../../../shared/markdown/markdown-linear-parse'

vi.mock('@pierre/words/no-math', { spy: true })

// Perf contract (PR #57377, STA-18626): streaming split bypasses remark on >4,000-char tails
// without collapsing settled blocks, and CommentMarkdown routes only oversized blocks to the
// linear parser.
beforeEach(() => {
  vi.mocked(wordsNoMath.renderToHtml).mockClear()
})

afterEach(() => {
  cleanup()
})

describe('STA-18626 renderer linear markdown routing contract', () => {
  it('bypasses remark parseTree on >4,000-char streaming tails and preserves settled blocks across fenced HTML', () => {
    const parseTree = vi.fn(() => ({ type: 'root' as const, children: [] }))
    const oversized = 'AV.VVx'.repeat(26_667)
    const split = splitMarkdownTopLevelBlocks(oversized, null, false, parseTree)
    expect(split.blocks).toHaveLength(1)
    expect(parseTree).toHaveBeenCalledTimes(0)

    const settledPrefix = Array.from({ length: 5 }, (_, i) => `Settled paragraph ${i}.`).join(
      '\n\n'
    )
    const initial = splitMarkdownTopLevelBlocks(settledPrefix, null)
    expect(initial.whole).toBe(false)
    expect(initial.blocks).toHaveLength(5)

    const appended = `${settledPrefix}\n\n\`\`\`tsx\n<div>hi</div>\n\`\`\`\n\n${'word '.repeat(900)}`
    expect(appended.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)
    const next = splitMarkdownTopLevelBlocks(appended, initial)
    expect(next.whole).toBe(false)
    expect(next.blocks.slice(0, 3)).toEqual(initial.blocks.slice(0, 3))
    expect(next.blocks.length).toBeGreaterThan(5)
  })

  it('routes >4,000-char single blocks through the linear parser once and keeps normal multi-block replies on remark', () => {
    const renderToHtmlSpy = vi.mocked(wordsNoMath.renderToHtml)
    const oversized = `**Heading** ${'AV.VVx'.repeat(1_000)}`
    expect(oversized.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)

    const { unmount } = render(<CommentMarkdown content={oversized} />)
    expect(renderToHtmlSpy).toHaveBeenCalledTimes(1)
    unmount()

    renderToHtmlSpy.mockClear()
    const multiBlock = [
      '```tsx\n<div>Hello</div>\nconst re = /[^a-z]/g\n```',
      '$$\nE = mc^2\n$$',
      ...Array.from({ length: 15 }, (_, index) => `Paragraph ${index}: ${'word '.repeat(60)}`)
    ].join('\n\n')
    expect(multiBlock.length).toBeGreaterThan(LINEAR_PARSE_MIN_CHARS)

    render(<CommentMarkdown content={multiBlock} />)
    expect(renderToHtmlSpy).toHaveBeenCalledTimes(0)
  })
})
