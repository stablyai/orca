import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { expect, it } from 'vitest'
import { chatMarkdownRemarkPlugins } from '../../../../../../shared/markdown/chat-markdown-pipeline'
import {
  parseLegacyNativeChatIdeaDirectiveLine,
  parseNativeChatDirectiveLine
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-directive'
import {
  collectNativeChatVisualFiles,
  exactTopLevelLines,
  nativeChatMountedDirectives,
  withLegacyNativeChatIdeasAsList,
  withoutMountedNativeChatVisualDirectiveLines,
  withoutNativeChatVisualDirectiveLines
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-markdown'
import { remarkNativeChatVisuals } from './native-chat-visual-markdown-syntax'

const hook = '::orca-webhook{hook="wh_0123456789abcdef"}'
const otherHook = '::orca-webhook{hook="wh_fedcba9876543210"}'

function createRenderer() {
  return unified()
    .use(remarkParse)
    .use(chatMarkdownRemarkPlugins)
    .use(remarkNativeChatVisuals, 'test')
}

function nonBlankLines(text: string): string[] {
  return text.split(/\r\n?|\n/).filter((line) => line.trim().length > 0)
}

function assertRendererParity(renderer: ReturnType<typeof createRenderer>, source: string): void {
  const normalized = withLegacyNativeChatIdeasAsList(source)
  if (source.includes('::orca-idea{')) {
    const parts = source.split(/(\r\n?|\n)/)
    for (const token of exactTopLevelLines(source, 'nativeChatIdea')) {
      parts[(token.line - 1) * 2] = `- ${parseLegacyNativeChatIdeaDirectiveLine(token.source)}`
    }
    expect(normalized, source).toBe(parts.join(''))
  }
  const tree = renderer.parse(normalized)
  renderer.runSync(tree, normalized)

  const mountedNodes = tree.children.flatMap((node) =>
    node.type === 'nativeChatVisual' && node.data?.hName === 'div' ? [node] : []
  )
  const expectedFiles = [...new Set(mountedNodes.flatMap((node) => (node.file ? [node.file] : [])))]
  const expectedLines = new Set(
    mountedNodes.flatMap((node) => (node.position ? [node.position.start.line] : []))
  )

  const files = new Set<string>()
  collectNativeChatVisualFiles(source, files)
  expect([...files], source).toEqual(expectedFiles)

  const mounted = nativeChatMountedDirectives(normalized)
  const exact = Array.from(
    exactTopLevelLines(normalized, 'nativeChatVisual'),
    ({ line, source }) => [line, parseNativeChatDirectiveLine(source)]
  )
  expect([...mounted], source).toEqual(exact.slice(0, 8))
  expect([...mounted.keys()], source).toEqual([...expectedLines])
  expect(
    [...mounted.values()].map((d) => (d.kind === 'webhook' ? d.value.hookId : d.value)),
    source
  ).toEqual(mountedNodes.map((node) => node.hookId ?? { file: node.file, title: node.title }))

  const stripped = withoutMountedNativeChatVisualDirectiveLines(source)
  const expectedKept = source
    .split(/\r\n?|\n/)
    .filter((line, index) => !expectedLines.has(index + 1) && line.trim().length > 0)
  expect(nonBlankLines(stripped), source).toEqual(expectedKept)
}

it('forks and strips exactly the visuals mounted by the chat renderer across CommonMark containers', () => {
  const renderer = createRenderer()
  const sample = '::orca-visual{file="sample.html"}'
  const actual = '::orca-visual{file="actual.html"}'
  const sources = [
    `-\t~~~\n\t${sample}\n\t~~~\n${actual}`,
    `- - \`\`\`\n    ${sample}\n    \`\`\`\n${actual}`,
    `-\n  ${sample}\n${actual}`,
    `> ~~~\n> ${sample}\n${actual}`,
    `> quote\n${actual}`,
    `- ~~~\n  ${sample}\n${actual}`,
    `~~~\n${sample}`,
    `| a | b |\n| - | - |\n| ${sample} | b |\n${actual}`,
    `<div>\n${sample}\n</div>\n\n正文\n${actual}`,
    `<custom-tag>\n${sample}\n</custom-tag>\n${actual}`,
    `$$\n${sample}\n$$\n${actual}`,
    `\\[\n${sample}\n\\]\n${actual}`,
    `[^1]:\n    ${sample}\n\n${actual}`,
    `${hook}\n\n${actual}\n${otherHook}`,
    Array.from({ length: 10 }, (_, idx) => `::orca-visual{file="v${idx}.html"}`).join('\n\n')
  ]
  for (const source of sources) {
    assertRendererParity(renderer, source)
  }
})

it('shares eight mounts across webhooks and visuals and leaves the ninth directive literal', () => {
  const source = [
    'Summary',
    hook,
    '::orca-visual{file="one.html"}',
    otherHook,
    '::orca-visual{file="two.html"}',
    hook,
    otherHook,
    hook,
    '::orca-visual{file="eight.html"}',
    '::orca-visual{file="nine.html"}'
  ].join('\n')
  expect(withoutNativeChatVisualDirectiveLines(source)).toBe('Summary')
  assertRendererParity(createRenderer(), source)
  const files = new Set<string>()
  collectNativeChatVisualFiles(source, files)
  expect([...files]).toEqual(['one.html', 'two.html', 'eight.html'])
  expect(withoutMountedNativeChatVisualDirectiveLines(source)).toBe(
    'Summary\n::orca-visual{file="nine.html"}'
  )
})

it.each([0, 1, 2, 3])('matches micromark and renderer on seeded corpus %i', (batch) => {
  const renderer = createRenderer()
  let seed = 0x5eed6526 + batch
  const nextInt = (max: number): number => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return Math.floor((seed / 0x100000000) * max)
  }
  const pick = <T>(items: readonly T[]): T => items[nextInt(items.length)]

  const prefixes = ['', ' ', '  ', '   ', '    ', '\t', '- ', '-\t', '1. ', '1)\t', '> ', '> > ']
  const blocks = [
    '~~~js\n\n~~~\t',
    '~~~\n  ~~~x',
    '```bad`info',
    '- item\n\n',
    '1. item\n\n  ```',
    '<not_tag\n```\n',
    '<pre>\n\n',
    '<!--',
    '-->',
    '  \t',
    '\u00a0',
    '\uFEFF~~~',
    '$$$',
    '$$ x',
    '::orca-idea{text="~~~"}',
    '::orca-visual{file="sample.html" title="a\0b"}',
    `${hook.padEnd(511)}\t`,
    '```text',
    '````js',
    '~~~',
    '~~~~',
    '<div>',
    '</div>',
    '<!-- note -->',
    '<custom-box>',
    '</custom-box>',
    '$$',
    '\\[',
    '\\]',
    '| a | b |\n| - | - |',
    '| col | col2 |',
    '---',
    '===',
    '[^fn]:',
    '[ref]: https://example.com',
    'plain prose line',
    'text with ::orca-visual{file="inline.html"} inline',
    '::orca-visual{file="v0.html"} ::orca-visual{file="v1.html"}',
    '::orca-visual{file="../escape.html"}',
    '::orca-visual{file="',
    '::orca-webhook{',
    hook,
    otherHook,
    '::orca-idea{text="try"}',
    '::orca-visual{file="s0.html"}',
    '::orca-visual{file="s1.html" title="Chart"}',
    '::orca-visual{file="s2.html"}',
    ''
  ]
  const lineEndings = ['\n', '\r\n', '\r'] as const

  for (let i = 0; i < 512; i++) {
    const lineCount = 1 + nextInt(14)
    const lines: string[] = []
    if (i % 20 === 0) {
      lines.push(
        hook,
        otherHook,
        hook,
        otherHook,
        hook,
        otherHook,
        hook,
        '::orca-visual{file="last.html"}',
        '::orca-visual{file="excess.html"}'
      )
    }
    for (let j = 0; j < lineCount; j++) {
      const prefix = pick(prefixes)
      const block = pick(blocks)
      lines.push(block === '' ? '' : `${prefix}${block}`)
    }
    lines.splice(
      nextInt(lines.length + 1),
      0,
      pick(['', ' ', '  ', '   ']) +
        pick([hook, '::orca-idea{text="try"}', '::orca-visual{file="chart.html"}'])
    )
    lines.push(pick([otherHook, '  ::orca-visual{file="late.html"}', '::orca-idea{text="end"}']))
    const eol = pick(lineEndings)
    const bom = nextInt(10) === 0 ? '\uFEFF' : ''
    const trailing = nextInt(3) === 0 ? eol : ''
    const source = `${bom}${lines.join(eol)}${trailing}`
    assertRendererParity(renderer, source)
  }
})
