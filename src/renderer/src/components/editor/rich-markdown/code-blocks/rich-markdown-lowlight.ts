import { getChangedRanges, getExtensionField } from '@tiptap/core'
import { CodeBlock } from '@tiptap/extension-code-block'
import CodeBlockLowlight, {
  type CodeBlockLowlightOptions
} from '@tiptap/extension-code-block-lowlight'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { createLowlight } from 'lowlight'
import { isMarkdownCarouselLanguage } from '../../../../../../shared/markdown/markdown-carousel'

type Lowlight = ReturnType<typeof createLowlight>
type HighlightNode = ReturnType<Lowlight['highlight']>['children'][number]
type CodeBlockAt = { node: ProseMirrorNode; pos: number }
type DocumentRange = { from: number; to: number }
type HighlightSpan = { text: string; classes: string[] }

function parseHighlightNodes(nodes: HighlightNode[], classes: string[] = []): HighlightSpan[] {
  return nodes.flatMap((node) => {
    if (node.type === 'text') {
      return [{ text: node.value, classes }]
    }
    if (node.type !== 'element') {
      return []
    }

    const className = node.properties.className
    const ownClasses = Array.isArray(className)
      ? className.map(String)
      : typeof className === 'string'
        ? [className]
        : []
    return parseHighlightNodes(node.children, [...classes, ...ownClasses])
  })
}

function highlightBlock(
  block: CodeBlockAt,
  lowlight: Lowlight,
  languages: ReadonlySet<string>,
  defaultLanguage: string | null | undefined
): Decoration[] {
  const language = (block.node.attrs.language as string | null | undefined) || defaultLanguage
  // Why: unlabeled and carousel fences stay plain, matching preview and avoiding highlightAuto cost.
  if (!language || isMarkdownCarouselLanguage(language)) {
    return []
  }
  const highlighted =
    languages.has(language) || lowlight.registered(language)
      ? lowlight.highlight(language, block.node.textContent)
      : lowlight.highlightAuto(block.node.textContent)
  const decorations: Decoration[] = []
  let from = block.pos + 1

  for (const span of parseHighlightNodes(highlighted.children)) {
    const to = from + span.text.length
    if (span.classes.length > 0) {
      decorations.push(Decoration.inline(from, to, { class: span.classes.join(' ') }))
    }
    from = to
  }

  return decorations
}

function findAllCodeBlocks(doc: ProseMirrorNode, name: string): CodeBlockAt[] {
  const blocks: CodeBlockAt[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === name) {
      blocks.push({ node, pos })
      return false
    }
    return true
  })
  return blocks
}

function findCodeBlocksNearRanges(
  doc: ProseMirrorNode,
  name: string,
  ranges: DocumentRange[]
): CodeBlockAt[] {
  const blocks = new Map<number, ProseMirrorNode>()
  const addResolvedBlocks = (position: number): void => {
    // Why: zero-width inserts and deletes have no nodesBetween span.
    const $position = doc.resolve(Math.max(0, Math.min(doc.content.size, position)))
    for (let depth = $position.depth; depth > 0; depth -= 1) {
      const node = $position.node(depth)
      if (node.type.name === name) {
        blocks.set($position.before(depth), node)
        break
      }
    }
    if ($position.nodeBefore?.type.name === name) {
      blocks.set($position.pos - $position.nodeBefore.nodeSize, $position.nodeBefore)
    }
    if ($position.nodeAfter?.type.name === name) {
      blocks.set($position.pos, $position.nodeAfter)
    }
  }

  for (const range of ranges) {
    const from = Math.max(0, Math.min(doc.content.size, range.from))
    const to = Math.max(from, Math.min(doc.content.size, range.to))
    if (from < to) {
      doc.nodesBetween(from, to, (node, pos) => {
        if (node.type.name === name) {
          blocks.set(pos, node)
          return false
        }
        return true
      })
    }
    addResolvedBlocks(from)
    if (to !== from) {
      addResolvedBlocks(to)
    }
  }
  return [...blocks].map(([pos, node]) => ({ node, pos }))
}

function createDecorations(
  doc: ProseMirrorNode,
  name: string,
  lowlight: Lowlight,
  languages: ReadonlySet<string>,
  defaultLanguage: string | null | undefined
): DecorationSet {
  return DecorationSet.create(
    doc,
    findAllCodeBlocks(doc, name).flatMap((block) =>
      highlightBlock(block, lowlight, languages, defaultLanguage)
    )
  )
}

function updateDecorations(
  transaction: Transaction,
  decorationSet: DecorationSet,
  name: string,
  lowlight: Lowlight,
  languages: ReadonlySet<string>,
  defaultLanguage: string | null | undefined
): DecorationSet {
  if (!transaction.docChanged) {
    return decorationSet
  }

  const changes = getChangedRanges(transaction)
  if (changes.length === 0) {
    // Why: attribute-only steps can change a code language without exposing a mapped range.
    return createDecorations(transaction.doc, name, lowlight, languages, defaultLanguage)
  }

  const oldBlocks = findCodeBlocksNearRanges(
    transaction.before,
    name,
    changes.map((change) => change.oldRange)
  )
  const staleDecorations = new Set<Decoration>()
  for (const block of oldBlocks) {
    for (const decoration of decorationSet.find(block.pos, block.pos + block.node.nodeSize)) {
      staleDecorations.add(decoration)
    }
  }
  const unchanged =
    staleDecorations.size > 0 ? decorationSet.remove([...staleDecorations]) : decorationSet
  // Why: mapped decorations stay valid outside code blocks touched by the transaction.
  const next = unchanged.map(transaction.mapping, transaction.doc)

  const newBlocks = findCodeBlocksNearRanges(
    transaction.doc,
    name,
    changes.map((change) => change.newRange)
  )
  return next.add(
    transaction.doc,
    newBlocks.flatMap((block) => highlightBlock(block, lowlight, languages, defaultLanguage))
  )
}

function createRichMarkdownLowlightPlugin({
  name,
  lowlight,
  defaultLanguage
}: {
  name: string
  lowlight: Lowlight
  defaultLanguage: string | null | undefined
}): Plugin<DecorationSet> {
  const languages = new Set(lowlight.listLanguages())
  const key = new PluginKey<DecorationSet>('richMarkdownLowlight')
  const plugin = new Plugin<DecorationSet>({
    key,
    state: {
      init: (_, { doc }) => createDecorations(doc, name, lowlight, languages, defaultLanguage),
      apply: (transaction, decorationSet) =>
        updateDecorations(transaction, decorationSet, name, lowlight, languages, defaultLanguage)
    },
    props: {
      decorations: (state) => key.getState(state)
    }
  })
  return plugin
}

// CommonMark lets a fence sit up to three spaces in, e.g. a list item's 4-space fence; Tiptap's parser drops those.
// Marked 17 strips the fence indent from code text for ``` fences, but not for ~~~ fences, so dedent ~~~ lines here.
const INDENTED_FENCE_START = /^( {1,3})(```|~~~)/

function normalizeIndentedFenceToken<T extends { raw?: string; text?: string }>(token: T): T {
  const match = token.raw ? INDENTED_FENCE_START.exec(token.raw) : null
  if (!match || !token.raw) {
    return token
  }
  const [, indent, fence] = match
  const raw = token.raw.slice(indent.length)
  if (fence !== '~~~' || typeof token.text !== 'string' || token.text.length === 0) {
    return { ...token, raw }
  }
  const lineIndent = new RegExp(`^ {1,${indent.length}}`, 'gm')
  return { ...token, raw, text: token.text.replace(lineIndent, '') }
}

// Code lines that could read as a closing fence: a fence run followed only by fence characters and trailing
// spaces or tabs. Accepting both is deliberate: it is the union of marked's and CommonMark's closing-fence rules.
const BACKTICK_CLOSER_LINE = /^ {0,3}(`{3,})(?!`)[`~]*[ \t]*$/gm
const TILDE_CLOSER_LINE = /^ {0,3}(~{3,})(?!~)[`~]*[ \t]*$/gm

// Why: the fence must outgrow every code line that could close it, or the block ends early on reopen.
function chooseFence(text: string, language: string, minLength: number): string {
  const fenceChar = language.includes('`') ? '~' : '`'
  const innerPattern = fenceChar === '~' ? TILDE_CLOSER_LINE : BACKTICK_CLOSER_LINE
  let length = minLength
  for (const match of text.matchAll(innerPattern)) {
    length = Math.max(length, match[1].length + 1)
  }
  return fenceChar.repeat(length)
}

export const RichMarkdownCodeBlockLowlight = CodeBlock.extend<CodeBlockLowlightOptions>({
  parseMarkdown(token, helpers) {
    return CodeBlock.config.parseMarkdown?.(normalizeIndentedFenceToken(token), helpers) ?? []
  },
  renderMarkdown(node, helpers) {
    const language = typeof node.attrs?.language === 'string' ? node.attrs.language : ''
    const text = node.content ? helpers.renderChildren(node.content) : ''
    const fence = chooseFence(text, language, isMarkdownCarouselLanguage(language) ? 4 : 3)
    return [`${fence}${language}`, text, fence].join('\n')
  },
  addOptions() {
    return { ...CodeBlockLowlight.options }
  },
  addKeyboardShortcuts() {
    // Why: Tiptap's Mod-Alt-c conflicts with Orca keybindings (editor.copyContext, fileExplorer.copyPath) and AltGr+C.
    const addBaseShortcuts = getExtensionField<
      NonNullable<typeof CodeBlock.config.addKeyboardShortcuts>
    >(CodeBlock, 'addKeyboardShortcuts', this)
    const shortcuts = { ...addBaseShortcuts?.() }
    delete shortcuts['Mod-Alt-c']
    return shortcuts
  },
  addProseMirrorPlugins() {
    // Why: Tiptap copies this method into child configs, so this.parent() would re-enter it and install a second plugin.
    const basePlugins = getExtensionField<
      NonNullable<typeof CodeBlock.config.addProseMirrorPlugins>
    >(CodeBlock, 'addProseMirrorPlugins', this)
    return [
      ...(basePlugins?.() ?? []),
      createRichMarkdownLowlightPlugin({
        name: this.name,
        lowlight: this.options.lowlight as Lowlight,
        defaultLanguage: this.options.defaultLanguage
      })
    ]
  }
})
