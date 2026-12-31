import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import { createNativeChatMentionExtension } from './native-chat-markdown-mentions'

type HastNode = {
  type: string
  tagName?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

function isHastNode(value: unknown): value is HastNode {
  return typeof value === 'object' && value !== null && 'type' in value
}

async function runMentionPipeline(
  source: string,
  plainBotNames: readonly string[],
  mentionNames: readonly string[] = []
): Promise<{ parents: string[]; plain: string }[]> {
  const ext = createNativeChatMentionExtension(mentionNames, true, false, null, plainBotNames)
  const processor = unified()
    .use(remarkParse)
    .use(ext.remarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(ext.rehypePlugins ?? [])
  const tree: unknown = await processor.run(processor.parse(source), { value: source })
  const hits: { parents: string[]; plain: string }[] = []
  const walk = (node: unknown, parents: string[]): void => {
    if (!isHastNode(node)) {
      return
    }
    const plain = node.properties?.dataOrcaBotPlain
    if (typeof plain === 'string') {
      hits.push({ parents, plain })
    }
    for (const child of node.children ?? []) {
      walk(child, [...parents, node.tagName ?? node.type])
    }
  }
  walk(tree, [])
  return hits
}

describe('createNativeChatMentionExtension post-rehype-raw pipeline', () => {
  const names = ['Billing Bot', 'Security Bot']

  it('excludes unclosed, self-closing nonvoid, quoted-attribute, and paired raw HTML anchors, code, spans, and headings', async () => {
    const excluded = [
      '<a href="https://example.org">Billing Bot',
      '<code>Billing Bot',
      '<span>Billing Bot',
      '<a/>Billing Bot',
      '<code/>Billing Bot',
      '<span/>Billing Bot',
      '<a title="x < y">Billing Bot</a>',
      '<code title="x < y">Billing Bot</code>',
      '<span title="x < y">Billing Bot</span>',
      '<a href="https://example.org">Billing Bot</a>',
      '<code>Billing Bot</code>',
      '<span title="Billing Bot">Billing Bot</span>',
      '# Billing Bot',
      '<h1>Billing Bot</h1>',
      '<A href="https://example.org">Billing Bot</A>',
      '<CODE>Billing Bot</CODE>',
      '`Billing Bot`',
      '```\nBilling Bot\n```',
      '[Billing Bot](https://example.org)',
      '<img src="https://example.org/a.png" alt="Billing Bot" />'
    ]

    for (const source of excluded) {
      expect(await runMentionPipeline(source, names), source).toEqual([])
    }
  })

  it('still linkifies bare bot display names in ordinary prose and after closed tags or void <br/>', async () => {
    expect(await runMentionPipeline('Billing Bot escalated this.', names)).toEqual([
      { parents: ['root', 'p'], plain: 'Billing Bot' }
    ])
    expect(await runMentionPipeline('<br/>Billing Bot', names)).toEqual([
      { parents: ['root', 'p'], plain: 'Billing Bot' }
    ])
    expect(
      await runMentionPipeline('<a href="https://example.org">x</a> Billing Bot', names)
    ).toEqual([{ parents: ['root', 'p'], plain: 'Billing Bot' }])
    expect(await runMentionPipeline('<span>x</span> Billing Bot', names)).toEqual([
      { parents: ['root', 'p'], plain: 'Billing Bot' }
    ])
    expect(await runMentionPipeline('**Billing Bot** and Security Bot', names)).toEqual([
      { parents: ['root', 'p', 'strong'], plain: 'Billing Bot' },
      { parents: ['root', 'p'], plain: 'Security Bot' }
    ])
    expect(await runMentionPipeline('@Billing Bot and Security Bot', names, names)).toEqual([
      { parents: ['root', 'p'], plain: 'Security Bot' }
    ])
  })
})
