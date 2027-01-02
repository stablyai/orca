import { registerMarkdownLookbehindTokenizerStart } from '../../markdown/source-scanning/markdown-tokenizer-start'
import { guardMarkdownDirectiveTokenizer } from '../../markdown/source-scanning/markdown-directive-tokenizer'
import type { AnyExtension, Editor, MarkdownLexerConfiguration } from '@tiptap/core'
import { Details, DetailsContent, DetailsSummary } from '@tiptap/extension-details'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { TextSelection } from '@tiptap/pm/state'
import { translate } from '@/i18n/i18n'
import {
  detailsBodyHtmlToMarkdown,
  extractDetailsSummaryHtml,
  isEditableDetailsHtmlBlock,
  matchDetailsHtmlBlock,
  parseDetailsAttributes,
  parseToggleHeadingVariant,
  renderDetailsOpeningTag,
  type DetailsHtmlToken,
  type ToggleHeadingVariant
} from './details-markdown-html'
import { readDetailsSummary, renderDetailsSummary, summarySource } from './details-summary-markdown'
import { createOrcaDetailsNodeView } from './rich-markdown-details-node-view'
import { encodeEdgeSpaces } from '../schema/rich-markdown-prose-entities'

const TOGGLE_HEADING_PLACEHOLDERS: Record<ToggleHeadingVariant, readonly [string, string]> = {
  'heading-1': ['auto.components.editor.rich.markdown.slash.commands.e66e7f04c6', 'Heading 1'],
  'heading-2': ['auto.components.editor.rich.markdown.slash.commands.c209a116b7', 'Heading 2'],
  'heading-3': ['auto.components.editor.rich.markdown.slash.commands.30566ee962', 'Heading 3'],
  'heading-4': ['auto.components.editor.rich.markdown.slash.commands.5f9a0ed7c4', 'Heading 4'],
  'heading-5': ['auto.components.editor.rich.markdown.slash.commands.8440fa4acf', 'Heading 5']
}

function toggleTextPlaceholder(): string {
  return translate('auto.components.editor.RichMarkdownEditor.togglePlaceholder', 'text')
}

function toggleHeadingPlaceholder(variant: ToggleHeadingVariant): string {
  const [key, fallback] = TOGGLE_HEADING_PLACEHOLDERS[variant]
  return translate(key, fallback)
}

export function getRichMarkdownPlaceholder(
  node: ProseMirrorNode,
  parent: ProseMirrorNode | null
): string {
  if (node.type.name !== 'detailsSummary') {
    return translate(
      'auto.components.editor.RichMarkdownEditor.placeholder',
      'Write markdown… Type / for blocks.'
    )
  }

  if (parent?.type.name !== 'details') {
    return toggleTextPlaceholder()
  }

  const variant = parseToggleHeadingVariant(parent.attrs.variant)
  return variant ? toggleHeadingPlaceholder(variant) : toggleTextPlaceholder()
}

function moveDetailsSummarySelectionToContent(editor: Editor): boolean {
  const { state, view } = editor
  const { selection } = state
  const { $from, empty } = selection

  if (!empty || $from.parent.type.name !== 'detailsSummary') {
    return false
  }

  const detailsDepth = $from.depth - 1
  if (detailsDepth < 1) {
    return false
  }

  const detailsNode = $from.node(detailsDepth)
  if (detailsNode.type.name !== 'details' || detailsNode.attrs.open === false) {
    return false
  }

  const detailsContent = detailsNode.child(1)
  if (detailsContent?.type.name !== 'detailsContent') {
    return false
  }

  const detailsStart = $from.before(detailsDepth)
  const detailsContentStart = detailsStart + 1 + detailsNode.child(0).nodeSize
  const firstBodyNode = detailsContent.firstChild
  if (!firstBodyNode?.isTextblock) {
    return false
  }

  const targetPos = detailsContentStart + 2
  const tr = state.tr.setSelection(TextSelection.near(state.doc.resolve(targetPos), 1))
  tr.scrollIntoView()
  view.dispatch(tr)

  return true
}

function moveFromEmptyDetailsBodyToSummary(editor: Editor): boolean {
  const { state, view } = editor
  const { selection } = state
  const { $from, empty } = selection

  if (!empty || !$from.parent.isTextblock || $from.parent.content.size !== 0) {
    return false
  }

  if ($from.parentOffset !== 0) {
    return false
  }

  const detailsContentDepth = $from.depth - 1
  if (detailsContentDepth < 1) {
    return false
  }

  const detailsContentNode = $from.node(detailsContentDepth)
  if (
    detailsContentNode.type.name !== 'detailsContent' ||
    detailsContentNode.childCount !== 1 ||
    $from.index(detailsContentDepth) !== 0
  ) {
    return false
  }

  const detailsDepth = detailsContentDepth - 1
  const detailsNode = $from.node(detailsDepth)
  if (detailsNode.type.name !== 'details' || detailsNode.childCount < 2) {
    return false
  }

  const summaryNode = detailsNode.child(0)
  if (summaryNode.type.name !== 'detailsSummary') {
    return false
  }

  const detailsStart = $from.before(detailsDepth)
  const summaryStart = detailsStart + 1
  const summaryTextEnd = summaryStart + summaryNode.nodeSize - 1

  // First Backspace reveals the empty toggle’s summary cursor; only the next press deletes it.
  const tr = state.tr.setSelection(TextSelection.near(state.doc.resolve(summaryTextEnd), -1))
  tr.scrollIntoView()
  view.dispatch(tr)

  return true
}

function exitEmptyDetailsBody(editor: Editor): boolean {
  const { state, view } = editor
  const { selection } = state
  const { $from, empty } = selection

  if (!empty || !$from.parent.isTextblock || $from.parent.content.size !== 0) {
    return false
  }

  const detailsContentDepth = $from.depth - 1
  if (detailsContentDepth < 1) {
    return false
  }

  const detailsContentNode = $from.node(detailsContentDepth)
  if (detailsContentNode.type.name !== 'detailsContent') {
    return false
  }

  const childIndex = $from.index(detailsContentDepth)
  if (childIndex !== detailsContentNode.childCount - 1) {
    return false
  }

  const detailsDepth = detailsContentDepth - 1
  const detailsNode = $from.node(detailsDepth)
  if (detailsNode.type.name !== 'details') {
    return false
  }

  const paragraphType = state.schema.nodes.paragraph
  const paragraph = paragraphType?.createAndFill()
  if (!paragraph) {
    return false
  }

  const currentBlockFrom = $from.before($from.depth)
  const currentBlockTo = $from.after($from.depth)
  const shouldRemoveTrailingEmptyBlock = detailsContentNode.childCount > 1
  let insertPos = $from.after(detailsDepth)
  const tr = state.tr

  if (shouldRemoveTrailingEmptyBlock) {
    tr.delete(currentBlockFrom, currentBlockTo)
    insertPos -= currentBlockTo - currentBlockFrom
  }

  // Allow Enter to escape an empty toggle while retaining detailsContent’s required child.
  tr.insert(insertPos, paragraph)
  tr.setSelection(TextSelection.create(tr.doc, insertPos + 1))
  tr.scrollIntoView()
  view.dispatch(tr)

  return true
}

export function tokenizeDetails(
  src: string,
  lexer: MarkdownLexerConfiguration
): DetailsHtmlToken | undefined {
  const detailsBlock = matchDetailsHtmlBlock(src, 0)
  if (!detailsBlock || !isEditableDetailsHtmlBlock(detailsBlock)) {
    return undefined
  }

  const summaryHtml = extractDetailsSummaryHtml(detailsBlock.inner)
  if (!summaryHtml) {
    return undefined
  }

  const body = detailsBlock.inner.slice(summaryHtml.rawLength)

  return {
    type: 'details',
    raw: detailsBlock.raw,
    block: true,
    attributes: parseDetailsAttributes(detailsBlock.openingAttributes),
    summaryHtml: summaryHtml.content,
    summaryTokens: readDetailsSummary(summaryHtml.content, (text) => lexer.inlineTokens(text)),
    // In a list item, marked reads prose as bare text, which a toggle body cannot hold.
    bodyTokens: lexer
      .blockTokens(detailsBodyHtmlToMarkdown(body))
      .map((token) => (token.type === 'text' ? { ...token, type: 'paragraph' } : token))
  }
}

const OrcaDetails = Details.extend({
  // Handle summary Enter before StarterKit splits paragraphs so titles lead into the toggle body.
  priority: 1000,

  addAttributes() {
    return {
      ...this.parent?.(),
      variant: {
        default: null,
        parseHTML: (element) => parseToggleHeadingVariant(element.getAttribute('data-orca-toggle')),
        renderHTML: ({ variant }) => {
          const parsed = parseToggleHeadingVariant(variant)
          return parsed ? { 'data-orca-toggle': parsed } : {}
        }
      },
      // The source tag had no Orca class; the HTML attribute carries that through copy and paste.
      plain: {
        default: false,
        parseHTML: (element) => element.hasAttribute('data-orca-plain'),
        renderHTML: ({ plain }) => (plain ? { 'data-orca-plain': '' } : {})
      }
    }
  },
  addNodeView() {
    return createOrcaDetailsNodeView(this)
  },
  addKeyboardShortcuts() {
    const parentShortcuts = this.parent?.() ?? {}

    return {
      ...parentShortcuts,
      Enter: ({ editor }) =>
        moveDetailsSummarySelectionToContent(editor) || parentShortcuts.Enter?.({ editor }) || false
    }
  },
  markdownTokenizer: {
    name: 'details',
    level: 'block',
    // HTML blocks open only at a line start; marked passes source.slice(1), so offset 0 never qualifies.
    start: registerMarkdownLookbehindTokenizerStart(
      '<',
      (source) => source.search(/(?<=[\n\r] {0,3})<details\b/i),
      4
    ),
    tokenize: (src, _tokens, lexer) => tokenizeDetails(src, lexer)
  },
  parseMarkdown: (token, helpers) => {
    const detailsToken = token as DetailsHtmlToken
    if (detailsToken.type !== 'details') {
      return []
    }

    const title = helpers.parseInline(detailsToken.summaryTokens ?? [])
    const summary = helpers.createNode(
      'detailsSummary',
      { sourceKey: summarySource(detailsToken.summaryHtml, title) },
      title
    )
    const body = helpers.parseChildren(detailsToken.bodyTokens ?? [])
    const content = helpers.createNode(
      'detailsContent',
      {},
      body.length > 0 ? body : [helpers.createNode('paragraph')]
    )

    return helpers.createNode('details', detailsToken.attributes ?? {}, [summary, content])
  },
  renderMarkdown: (node, helpers) => {
    const summary = node.content?.find((child) => child.type === 'detailsSummary')
    const content = node.content?.find((child) => child.type === 'detailsContent')
    const summaryText = renderDetailsSummary(summary, helpers)
    const body = encodeEdgeSpaces(helpers.renderChildren(content?.content ?? [], '\n\n')).trim()

    return `${renderDetailsOpeningTag(node.attrs)}\n<summary>${summaryText}</summary>\n\n${body}\n\n</details>`
  }
})

const OrcaDetailsSummary = DetailsSummary.extend({
  addAttributes: () => ({
    sourceKey: { default: {}, rendered: false, parseHTML: () => null }
  }),
  markdownTokenizer: guardMarkdownDirectiveTokenizer(
    DetailsSummary.config.markdownTokenizer,
    'detailsSummary'
  ),
  // parseInline emits images/math; upstream’s text-only summary becomes invalid and crashes when the first edit rebuilds it.
  content: 'inline*'
})

const OrcaDetailsContent = DetailsContent.extend({
  markdownTokenizer: guardMarkdownDirectiveTokenizer(
    DetailsContent.config.markdownTokenizer,
    'detailsContent'
  ),
  // Handle double Enter before StarterKit’s paragraph split so users can escape toggles.
  priority: 1000,

  addKeyboardShortcuts() {
    const parentShortcuts = this.parent?.() ?? {}

    return {
      ...parentShortcuts,
      Enter: ({ editor }) =>
        exitEmptyDetailsBody(editor) || parentShortcuts.Enter?.({ editor }) || false,
      Backspace: ({ editor }) =>
        moveFromEmptyDetailsBodyToSummary(editor) ||
        parentShortcuts.Backspace?.({ editor }) ||
        false
    }
  }
})

export function createOrcaDetailsExtensions(): AnyExtension[] {
  return [
    OrcaDetails.configure({
      persist: true,
      HTMLAttributes: {
        class: 'orca-details'
      }
    }),
    OrcaDetailsSummary,
    OrcaDetailsContent
  ]
}
