import { describe, expect, it } from 'vitest'
import { unified } from 'unified'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { type Options as SanitizeSchema } from 'rehype-sanitize'
import { commentMarkdownSanitizeSchema } from '#shared/markdown/comment-markdown-sanitize-schema'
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

async function runSanitizedMentionPipeline(
  source: string,
  plainBotNames: readonly string[],
  mentionNames: readonly string[] = []
): Promise<{
  mentions: { parents: string[]; kind: string; name: string }[]
  leftoverSkipMarkers: number
}> {
  const ext = createNativeChatMentionExtension(mentionNames, true, false, null, plainBotNames)
  const attributes: NonNullable<SanitizeSchema['attributes']> = {
    ...commentMarkdownSanitizeSchema.attributes
  }
  for (const [tagName, attrNames] of Object.entries(ext.sanitizeAttributes)) {
    attributes[tagName] = [...(attributes[tagName] ?? []), ...attrNames]
  }
  attributes.span = [...(attributes.span ?? []), 'dataNativeChatFileText']

  const processor = unified()
    .use(remarkParse)
    .use(ext.remarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(rehypeRaw)
    .use(ext.preSanitizeRehypePlugins ?? [])
    .use(rehypeSanitize, { ...commentMarkdownSanitizeSchema, attributes })
    .use(ext.rehypePlugins ?? [])

  const tree: unknown = await processor.run(processor.parse(source), { value: source })
  const mentions: { parents: string[]; kind: string; name: string }[] = []
  let leftoverSkipMarkers = 0
  const walk = (node: unknown, parents: string[]): void => {
    if (!isHastNode(node)) {
      return
    }
    if (
      node.properties?.dataOrcaSkipMention !== undefined ||
      node.properties?.['data-orca-skip-mention'] !== undefined
    ) {
      leftoverSkipMarkers++
    }
    const kind = node.properties?.dataOrcaMention
    if (typeof kind === 'string') {
      const plain = node.properties?.dataOrcaBotPlain
      const botName = node.properties?.dataOrcaBotName
      const name = typeof plain === 'string' ? plain : typeof botName === 'string' ? botName : kind
      mentions.push({ parents, kind, name })
    }
    for (const child of node.children ?? []) {
      walk(child, [...parents, node.tagName ?? node.type])
    }
  }
  walk(tree, [])
  return { mentions, leftoverSkipMarkers }
}

describe('createNativeChatMentionExtension unified post-sanitize pipeline', () => {
  const names = ['Billing Bot', 'Security Bot']

  it('excludes sanitized-away raw HTML containers, raw anchors/code/spans/headings, and @mentions inside links or code', async () => {
    const excluded = [
      '<style>Billing Bot</style>',
      '<button>Billing Bot</button>',
      '<textarea>Billing Bot</textarea>',
      '<script>Billing Bot</script>',
      '<a href="https://example.org">@Billing Bot</a>',
      '<code>@Billing Bot</code>',
      '<button>@Billing Bot</button>',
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
      const result = await runSanitizedMentionPipeline(source, names, names)
      expect(result, source).toEqual({ mentions: [], leftoverSkipMarkers: 0 })
    }
  })

  it('still linkifies bare bot names and @mentions in prose, formatting tags, and after closed tags or void <br/>', async () => {
    expect(await runSanitizedMentionPipeline('Billing Bot escalated this.', names)).toEqual({
      mentions: [{ parents: ['root', 'p'], kind: 'bot-plain', name: 'Billing Bot' }],
      leftoverSkipMarkers: 0
    })
    expect(await runSanitizedMentionPipeline('<br/>Billing Bot', names)).toEqual({
      mentions: [{ parents: ['root', 'p'], kind: 'bot-plain', name: 'Billing Bot' }],
      leftoverSkipMarkers: 0
    })
    expect(
      await runSanitizedMentionPipeline('<a href="https://example.org">x</a> Billing Bot', names)
    ).toEqual({
      mentions: [{ parents: ['root', 'p'], kind: 'bot-plain', name: 'Billing Bot' }],
      leftoverSkipMarkers: 0
    })
    expect(await runSanitizedMentionPipeline('<span>x</span> Billing Bot', names)).toEqual({
      mentions: [{ parents: ['root', 'p'], kind: 'bot-plain', name: 'Billing Bot' }],
      leftoverSkipMarkers: 0
    })
    expect(
      await runSanitizedMentionPipeline('@Billing Bot and Security Bot', names, names)
    ).toEqual({
      mentions: [
        { parents: ['root', 'p'], kind: 'bot', name: 'Billing Bot' },
        { parents: ['root', 'p'], kind: 'bot-plain', name: 'Security Bot' }
      ],
      leftoverSkipMarkers: 0
    })
    // Allowed non-excluded formatting/container HTML elements (such as <b> and <div>) remain eligible like Markdown **bold**.
    expect(await runSanitizedMentionPipeline('<b>Billing Bot</b>', names)).toEqual({
      mentions: [{ parents: ['root', 'p', 'b'], kind: 'bot-plain', name: 'Billing Bot' }],
      leftoverSkipMarkers: 0
    })
    expect(await runSanitizedMentionPipeline('<div>Billing Bot</div>', names)).toEqual({
      mentions: [{ parents: ['root', 'div'], kind: 'bot-plain', name: 'Billing Bot' }],
      leftoverSkipMarkers: 0
    })
  })
})
