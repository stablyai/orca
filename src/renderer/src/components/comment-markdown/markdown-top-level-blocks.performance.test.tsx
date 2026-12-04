// @vitest-environment happy-dom
import { threadCpuUsage } from 'node:process'
import { cleanup, render } from '@testing-library/react'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { afterEach, expect, it } from 'vitest'
import CommentMarkdown from './CommentMarkdown'
import { splitMarkdownTopLevelBlocks, type MarkdownBlockSplit } from './markdown-top-level-blocks'

afterEach(cleanup)

const seeds = [
  ['unbroken punctuated word', 'AV.VVx'],
  ['unbroken emphasis openers', '*x'],
  ['space-separated runs of emphasis openers', `${'*x'.repeat(500)} `],
  ['mixed emphasis openers', '*a_b* '],
  ['backtick openers', '`x '],
  ['dense short paragraphs', `${'*x'.repeat(64)}\n\n`],
  ['long hyphen thematic break', '-'],
  ['plain prose', `${'The worker checks the journal and reads the result. '.repeat(10)}\n\n`]
] as const

const fill = (seed: string, length: number): string =>
  seed.repeat(Math.ceil(length / seed.length)).slice(0, length)

function fastestMilliseconds(run: () => void): number {
  run()
  const samples = Array.from({ length: 5 }, () => {
    const start = threadCpuUsage()
    let runs = 0
    let microseconds: number
    do {
      run()
      runs += 1
      const elapsed = threadCpuUsage(start)
      microseconds = elapsed.user + elapsed.system
    } while (microseconds < 40_000)
    return microseconds / runs / 1000
  })
  return Math.min(...samples)
}

// STA-18626: Live block splitting must scale linearly across adversarial punctuation and plain prose.
it.each(seeds)(
  'bounds the live block splitter at 160k for %s',
  (_, seed) => {
    const small = fill(seed, 16_000)
    const large = fill(seed, 160_000)
    splitMarkdownTopLevelBlocks(large, null, true)
    const smallSplit = fastestMilliseconds(
      () => void splitMarkdownTopLevelBlocks(small, null, true)
    )
    const largeSplit = fastestMilliseconds(
      () => void splitMarkdownTopLevelBlocks(large, null, true)
    )
    expect(largeSplit).toBeLessThanOrEqual(12 * smallSplit)
    expect(largeSplit).toBeLessThanOrEqual(150)
  },
  15_000
)

// STA-18626: Runaway unbroken replies and nested audit bypasses must stay bounded in SSR and streaming renderer.
it('bounds reopened SSR, streaming renderer, and incremental splits on unbroken replies and nested audit bypasses', () => {
  const renderProps = (content: string, growing: boolean) =>
    createElement(CommentMarkdown, {
      content,
      growing,
      math: true,
      unknownHtmlAsText: true,
      singleTildeStrikethrough: false
    })

  renderToStaticMarkup(renderProps('Hello **world**', false))
  const payload = '[a]('.repeat(100_000)
  const cases = [
    fill('AV.VVx', 160_000),
    `-\t- foo\n\n        ${payload}`,
    `- > \`\`\`\n  > \`\`\`\n  > ${payload}`
  ]

  for (const source of cases) {
    const ssrMs = fastestMilliseconds(() => void renderToStaticMarkup(renderProps(source, false)))
    const streamMs = fastestMilliseconds(() => {
      render(renderProps(source, true))
      cleanup()
    })
    expect(ssrMs).toBeLessThanOrEqual(350)
    expect(streamMs).toBeLessThanOrEqual(450)
  }

  for (const source of [
    `-\t- foo\n\n        ${'[a]('.repeat(5_000)}`,
    `- > \`\`\`\n  > \`\`\`\n  > ${'[a]('.repeat(5_000)}`
  ]) {
    const incrementalMs = fastestMilliseconds(() => {
      let previous: MarkdownBlockSplit | null = null
      for (let end = 257; end < source.length; end += 257) {
        previous = splitMarkdownTopLevelBlocks(source.slice(0, end), previous, true)
      }
      splitMarkdownTopLevelBlocks(source, previous, true)
    })
    expect(incrementalMs).toBeLessThanOrEqual(350)
  }
}, 30_000)
