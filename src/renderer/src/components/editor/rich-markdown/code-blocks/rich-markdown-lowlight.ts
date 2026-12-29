import { getExtensionField } from '@tiptap/core'
import { CodeBlock, type CodeBlockOptions } from '@tiptap/extension-code-block'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Mapping, StepMap } from '@tiptap/pm/transform'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { isMarkdownCarouselLanguage } from '../../../../../../shared/markdown/markdown-carousel'
import {
  highlightMarkdownCodeSpans,
  normalizeMarkdownHighlightLanguage,
  subscribeMarkdownCodeCssHighlightsSupport,
  supportsMarkdownCodeCssHighlights
} from '@/lib/markdown/markdown-code-highlight'
import {
  createMarkdownCodeCssHighlightController,
  findScrollContainer,
  type HighlightableCodeBlockTarget,
  type MarkdownCodeCssHighlightController
} from '@/lib/markdown/markdown-code-css-highlights'
import {
  isPierreHighlightsReady,
  subscribePierreHighlightsReady
} from '@/lib/syntax-highlighting/pierre-highlights-loader'
import { getChangedRangesOrBounds } from '../clipboard/rich-markdown-bulk-edit'

type RichMarkdownCodeBlockOptions = CodeBlockOptions & {
  defaultLanguage: string | null | undefined
  /** Code highlighted in one update, which is synchronous; blocks past it stay plain. */
  maxHighlightedCode: number
}

type HighlightOptions = Pick<RichMarkdownCodeBlockOptions, 'defaultLanguage' | 'maxHighlightedCode'>

type CodeBlockAt = { node: ProseMirrorNode; pos: number }
type DocumentRange = { from: number; to: number }

function highlightBlocks(
  blocks: CodeBlockAt[],
  { defaultLanguage, maxHighlightedCode }: HighlightOptions
): Decoration[] {
  let remaining = maxHighlightedCode
  return blocks.flatMap((block) => {
    if (block.node.content.size > remaining) {
      return []
    }
    const decorations = highlightBlock(block, defaultLanguage)
    if (decorations.length > 0) {
      remaining -= block.node.content.size
    }
    return decorations
  })
}

function highlightBlock(
  block: CodeBlockAt,
  defaultLanguage: string | null | undefined
): Decoration[] {
  const language = (block.node.attrs.language as string | null | undefined) || defaultLanguage
  // Why: unlabeled and carousel fences stay plain, matching preview.
  if (!language || isMarkdownCarouselLanguage(language)) {
    return []
  }
  const spans = highlightMarkdownCodeSpans(language, block.node.textContent)
  if (!spans) {
    return []
  }
  const decorations: Decoration[] = []
  let from = block.pos + 1

  for (const span of spans) {
    const to = from + span.text.length
    if (span.style) {
      decorations.push(Decoration.inline(from, to, { class: 'orca-hl', style: span.style }))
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
      }
    }
  }

  for (const range of ranges) {
    const from = Math.max(0, Math.min(doc.content.size, range.from))
    const to = Math.max(from, Math.min(doc.content.size, range.to))
    addResolvedBlocks(from)
    if (to !== from) {
      addResolvedBlocks(to)
    }
    doc.nodesBetween(from, to, (node, pos) => {
      if (node.type.name === name) {
        blocks.set(pos, node)
        return false
      }
      return true
    })
  }

  return Array.from(blocks, ([pos, node]) => ({ pos, node }))
}

function createDecorations(
  doc: ProseMirrorNode,
  name: string,
  options: HighlightOptions
): DecorationSet {
  return DecorationSet.create(doc, highlightBlocks(findAllCodeBlocks(doc, name), options))
}

function updateDecorations(
  transaction: Transaction,
  decorationSet: DecorationSet,
  name: string,
  options: HighlightOptions,
  pluginKey: PluginKey<DecorationSet>
): DecorationSet {
  if (transaction.getMeta(pluginKey)) {
    return createDecorations(transaction.doc, name, options)
  }
  if (!transaction.docChanged) {
    return decorationSet
  }

  const changedRanges = getChangedRangesOrBounds(transaction)
  if (changedRanges.length === 0) {
    return createDecorations(transaction.doc, name, options)
  }

  const oldBlocks = findCodeBlocksNearRanges(
    transaction.before,
    name,
    changedRanges.map((range) => range.oldRange)
  )
  const newBlocks = findCodeBlocksNearRanges(
    transaction.doc,
    name,
    changedRanges.map((range) => range.newRange)
  )
  if (oldBlocks.length === 0 && newBlocks.length === 0) {
    return decorationSet.map(transaction.mapping, transaction.doc)
  }

  // Mapping over replaced code drops its old colors in one pass; DecorationSet.remove is quadratic.
  // Skip fully deleted blocks: the transaction drops their colors, and a step for each is quadratic.
  const survivingBlocks = oldBlocks.filter(
    ({ node, pos }) =>
      transaction.mapping.map(pos, 1) < transaction.mapping.map(pos + node.nodeSize, -1)
  )
  const mapping = new Mapping(
    survivingBlocks.map(({ node, pos }) => new StepMap([pos, node.nodeSize, node.nodeSize]))
  )
  mapping.appendMapping(transaction.mapping)
  const cleaned = decorationSet.map(mapping, transaction.doc)

  return cleaned.add(transaction.doc, highlightBlocks(newBlocks, options))
}

function resolveCodeBlockContentElement(nodeDom: Node | null): HTMLElement | null {
  if (!(nodeDom instanceof HTMLElement)) {
    return null
  }
  // Skip ReactNodeView chrome (<select>, copy button, Mermaid/carousel previews) so text offsets match node.textContent.
  return (
    nodeDom.querySelector<HTMLElement>('[data-node-view-content-react]') ??
    nodeDom.querySelector<HTMLElement>('pre[data-node-view-content]') ??
    nodeDom.querySelector<HTMLElement>('code') ??
    nodeDom
  )
}

// Cap the ProseMirror inline-decoration fallback when CSS.highlights is unavailable.
const FALLBACK_MAX_HIGHLIGHTED_CODE = 8_192

function createRichMarkdownHighlightPlugin({
  name,
  ...options
}: HighlightOptions & { name: string }): Plugin<DecorationSet> {
  const key = new PluginKey<DecorationSet>('richMarkdownHighlight')
  let initializedWithHighlights = false
  const fallbackOptions: HighlightOptions = {
    ...options,
    maxHighlightedCode: Math.min(options.maxHighlightedCode, FALLBACK_MAX_HIGHLIGHTED_CODE)
  }
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: (_, { doc }) => {
        if (supportsMarkdownCodeCssHighlights()) {
          return DecorationSet.empty
        }
        initializedWithHighlights = isPierreHighlightsReady()
        return createDecorations(doc, name, fallbackOptions)
      },
      apply: (transaction, decorationSet) => {
        if (supportsMarkdownCodeCssHighlights()) {
          return DecorationSet.empty
        }
        return updateDecorations(transaction, decorationSet, name, fallbackOptions, key)
      }
    },
    view: (editorView) => {
      let missedDomOnSync = false
      let controller: MarkdownCodeCssHighlightController | null = null
      let pierreUnsubscribe: (() => void) | null = null

      const refreshFallbackDecorations = (): void => {
        if (!editorView.isDestroyed && findAllCodeBlocks(editorView.state.doc, name).length > 0) {
          editorView.dispatch(editorView.state.tr.setMeta(key, true))
        }
      }

      const startCssController = (): void => {
        if (controller) {
          return
        }
        controller = createMarkdownCodeCssHighlightController({
          getBlocks: () => {
            if (editorView.isDestroyed) {
              return []
            }
            const blocks = findAllCodeBlocks(editorView.state.doc, name)
            const targets: HighlightableCodeBlockTarget[] = []
            let remaining = options.maxHighlightedCode
            missedDomOnSync = false
            for (let i = 0; i < blocks.length; i += 1) {
              const block = blocks[i]!
              const rawLanguage =
                (block.node.attrs.language as string | null | undefined) || options.defaultLanguage
              const language = normalizeMarkdownHighlightLanguage(rawLanguage)
              if (!language) {
                continue
              }
              if (block.node.content.size > remaining) {
                continue
              }
              const element = resolveCodeBlockContentElement(editorView.nodeDOM(block.pos))
              if (!element) {
                missedDomOnSync = true
                continue
              }
              remaining -= block.node.content.size
              targets.push({
                element,
                language,
                readCode: () => block.node.textContent
              })
            }
            return targets
          },
          getScrollRoot: () => findScrollContainer(editorView.dom),
          getObservedElement: () => editorView.dom
        })
        controller.syncNow(true)
        // ReactNodeView portals mount asynchronously after initial view creation.
        controller.scheduleSync(false)
      }

      const stopCssController = (): void => {
        controller?.destroy()
        controller = null
      }

      const ensureFallbackReadySubscription = (): void => {
        if (isPierreHighlightsReady()) {
          return
        }
        pierreUnsubscribe ??= subscribePierreHighlightsReady(() => {
          pierreUnsubscribe = null
          if (!supportsMarkdownCodeCssHighlights()) {
            refreshFallbackDecorations()
          }
        })
      }

      if (supportsMarkdownCodeCssHighlights()) {
        startCssController()
      } else if (!initializedWithHighlights && isPierreHighlightsReady()) {
        queueMicrotask(refreshFallbackDecorations)
      } else {
        ensureFallbackReadySubscription()
      }

      const unsubscribeSupport = subscribeMarkdownCodeCssHighlightsSupport(() => {
        if (editorView.isDestroyed) {
          return
        }
        if (supportsMarkdownCodeCssHighlights()) {
          pierreUnsubscribe?.()
          pierreUnsubscribe = null
          // Drop any fallback ProseMirror inline decorations before painting via CSS.highlights.
          editorView.dispatch(editorView.state.tr.setMeta(key, true))
          startCssController()
        } else {
          stopCssController()
          ensureFallbackReadySubscription()
          refreshFallbackDecorations()
        }
      })

      return {
        update: (view, prevState) => {
          if (!controller) {
            return
          }
          if (view.state.doc !== prevState.doc) {
            controller.syncNow(false)
            if (missedDomOnSync) {
              controller.scheduleSync(false)
            }
          } else {
            // Search/annotation transactions can split code text nodes even when selection also changes.
            controller.scheduleSync(false)
          }
        },
        destroy: () => {
          unsubscribeSupport()
          pierreUnsubscribe?.()
          pierreUnsubscribe = null
          stopCssController()
        }
      }
    },
    props: {
      decorations: (state) => key.getState(state)
    }
  })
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

export const RichMarkdownCodeBlockLowlight = CodeBlock.extend<RichMarkdownCodeBlockOptions>({
  parseMarkdown(token, helpers) {
    return (
      CodeBlock.config.parseMarkdown?.call(this, normalizeIndentedFenceToken(token), helpers) ?? []
    )
  },
  renderMarkdown(node, helpers) {
    const language = typeof node.attrs?.language === 'string' ? node.attrs.language : ''
    const text = node.content ? helpers.renderChildren(node.content) : ''
    const fence = chooseFence(text, language, isMarkdownCarouselLanguage(language) ? 4 : 3)
    return [`${fence}${language}`, text, fence].join('\n')
  },
  addOptions() {
    return {
      ...CodeBlock.options,
      defaultLanguage: null,
      maxHighlightedCode: Infinity
    }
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
      createRichMarkdownHighlightPlugin({
        name: this.name,
        defaultLanguage: this.options.defaultLanguage,
        maxHighlightedCode: this.options.maxHighlightedCode
      })
    ]
  }
})
