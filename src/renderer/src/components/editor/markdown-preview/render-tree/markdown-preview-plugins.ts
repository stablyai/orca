import type { Options as ReactMarkdownOptions } from 'react-markdown'
import type { Link, LinkReference, Nodes, Root as MdastRoot } from 'mdast'
import { botItemReferenceNumber } from '#shared/bots/items/bot-item-references'
import rehypeKatex from 'rehype-katex'
import rehypeRaw from 'rehype-raw'
import rehypeSanitize, { defaultSchema } from 'rehype-sanitize'
import rehypeSlug from 'rehype-slug'
import remarkCjkFriendly from 'remark-cjk-friendly/parseOnly'
import remarkFrontmatter from 'remark-frontmatter'
import remarkGfm from 'remark-gfm'
import remarkMath from 'remark-math'
import type { Element, ElementContent, Root, Text } from 'hast'
import { rehypeMarkdownPreviewColumnWidths } from './markdown-preview-table-layout'
import { visitParents } from 'unist-util-visit-parents'
import { remarkMarkdownDocLinks } from '../../markdown/documents/markdown-doc-links'
import { MARKDOWN_FRONT_MATTER_FORMATS } from '../../markdown/source-scanning/markdown-frontmatter'
import { GITHUB_CALLOUT_SANITIZE_ATTRIBUTE } from '../../../../../../shared/github/markdown/github-callouts'
import { remarkCjkStrikethrough } from '#shared/markdown/remark-cjk-emphasis'
import { remarkGitHubCallouts } from '../../../../../../shared/markdown/remark-github-callouts'
import { remarkLineBreaks } from '../../../../../../shared/markdown/remark-line-breaks'
import { remarkSkipImpossibleGfm } from '../../../../../../shared/markdown/remark-gfm-probes'
import { remarkGfmTagFilter } from '../../../../../../shared/markdown/remark-gfm-tag-filter'
import { remarkAutolinkLiteralProseBoundary } from '@/lib/markdown/remark-autolink-literal-prose-boundary'
import { rehypePierreHighlight } from '@/lib/markdown/markdown-code-highlight'
import { MARKDOWN_MATH_KATEX_SETTINGS } from '../../../../../../shared/markdown/markdown-math-rules'
import { remarkSingleDollarMath } from '../../../../../../shared/markdown/chat-markdown-math'
import {
  escapeLiteralPercent,
  filesystemPathToFileUri
} from '../../../../../../shared/file-links/file-uri-path'
import { toSameFolderFileLinkHref } from '../../../../../../shared/file-links/file-link-location'

const WINDOWS_DRIVE_PATH_PATTERN = /^[A-Za-z]:[\\/]/

function windowsDriveHrefToFileUri(rawHref: string): string {
  const suffixIndex = rawHref.search(/[?#]/)
  const pathPart = suffixIndex === -1 ? rawHref : rawHref.slice(0, suffixIndex)
  const suffix = suffixIndex === -1 ? '' : rawHref.slice(suffixIndex)
  let decodedPath = pathPart
  try {
    // Decode existing %XX escapes once while leaving bare % (e.g. 100%.md) literal before encoding.
    decodedPath = decodeURIComponent(escapeLiteralPercent(pathPart))
  } catch {
    decodedPath = pathPart
  }
  const baseUri = filesystemPathToFileUri(decodedPath)
  if (!suffix) {
    return baseUri
  }
  const url = new URL(baseUri)
  if (suffix.startsWith('#')) {
    url.hash = suffix
    return url.toString()
  }
  const hashIndex = suffix.indexOf('#')
  url.search = hashIndex === -1 ? suffix : suffix.slice(0, hashIndex)
  if (hashIndex !== -1) {
    url.hash = suffix.slice(hashIndex)
  }
  return url.toString()
}

function markItemLink(node: Link | LinkReference, url: string | undefined): void {
  if (botItemReferenceNumber(url) !== null) {
    // Keep the item reference as inert data, never as a navigable custom protocol.
    node.data ??= {}
    node.data.hProperties = { ...node.data.hProperties, dataOrcaBotItem: url }
  }
}

function remarkPreviewLinks() {
  return (tree: MdastRoot) => {
    const definitions = new Map<string, string>()
    const references: LinkReference[] = []
    const visit = (node: Nodes): void => {
      if (node.type === 'linkReference') {
        references.push(node)
      }
      if (node.type === 'link' || node.type === 'image' || node.type === 'definition') {
        const url = node.url
        if (node.type === 'link') {
          markItemLink(node, url)
        } else if (node.type === 'definition') {
          // Match mdast-util-to-hast: the first definition wins, even for a non-item link.
          const id = node.identifier.toUpperCase()
          if (!definitions.has(id)) {
            definitions.set(id, url)
          }
        }
        if (WINDOWS_DRIVE_PATH_PATTERN.test(url)) {
          try {
            node.url = windowsDriveHrefToFileUri(url)
          } catch {
            node.url = ''
          }
        } else if (node.type !== 'image') {
          node.url = toSameFolderFileLinkHref(url)
        }
      }
      if ('children' in node) {
        for (const child of node.children) {
          visit(child)
        }
      }
    }
    visit(tree)
    for (const reference of references) {
      markItemLink(reference, definitions.get(reference.identifier.toUpperCase()))
    }
  }
}

// Why: GitHub links also jump to `<a name>`; as an id it goes through the same sanitizer and anchor lookup.
function rehypeNamedAnchorIds() {
  return (tree: Root): void => {
    visitParents(tree, 'element', ({ tagName, properties }) => {
      if (tagName === 'a' && properties.name && !properties.id) {
        properties.id = properties.name
      }
    })
  }
}

function normalizePreBreaks(node: Root | Element, inPre = false): void {
  for (let index = 0; index < node.children.length; index += 1) {
    const child = node.children[index]
    if (child?.type !== 'element') {
      continue
    }
    if (!inPre || child.tagName !== 'br') {
      normalizePreBreaks(child, inPre || child.tagName === 'pre')
      continue
    }
    const next = node.children[index + 1]
    // A soft break already renders as `<br>` plus a newline; another newline would copy a blank line.
    if (next?.type === 'text' && next.value.startsWith('\n')) {
      continue
    }
    const { id } = child.properties
    const newline: Text = { type: 'text', value: '\n', position: child.position }
    node.children[index] =
      typeof id === 'string'
        ? {
            type: 'element',
            tagName: 'span',
            properties: { id },
            children: [newline],
            position: child.position
          }
        : newline
  }
}

function rehypeNormalizePreBreaks() {
  return (tree: Root): void => normalizePreBreaks(tree)
}

// Authored ids are prefixed by the sanitizer; heading slugs are not.
export const MARKDOWN_PREVIEW_HTML_ID_PREFIX = 'user-content-'

const markdownPreviewSanitizeSchema = {
  ...defaultSchema,
  clobberPrefix: MARKDOWN_PREVIEW_HTML_ID_PREFIX,
  tagNames: [...(defaultSchema.tagNames ?? []), 'details', 'summary', 'kbd', 'sub', 'sup', 'ins'],
  protocols: {
    ...defaultSchema.protocols,
    // Why: keep file:// through sanitize so the click handler can open the target.
    href: [...(defaultSchema.protocols?.href ?? []), 'file'],
    // attachment: is inert in a browser; notebook cells map it to the cell's own image data.
    src: [...(defaultSchema.protocols?.src ?? []), 'file', 'attachment']
  },
  attributes: {
    ...defaultSchema.attributes,
    '*': [...(defaultSchema.attributes?.['*'] ?? []), 'id'],
    a: [...(defaultSchema.attributes?.a ?? []), 'href', 'title', 'dataOrcaBotItem'],
    blockquote: [
      ...(defaultSchema.attributes?.blockquote ?? []),
      GITHUB_CALLOUT_SANITIZE_ATTRIBUTE
    ],
    code: [
      ...(defaultSchema.attributes?.code ?? []),
      ['className', /^language-[\w-]+$/, 'math-inline', 'math-display']
    ],
    div: [...(defaultSchema.attributes?.div ?? []), ['className', /^language-[\w-]+$/], 'align'],
    details: [
      ...(defaultSchema.attributes?.details ?? []),
      'open',
      ['className', 'orca-details'],
      ['dataOrcaToggle', 'heading-1', 'heading-2', 'heading-3', 'heading-4', 'heading-5']
    ],
    h1: [...(defaultSchema.attributes?.h1 ?? []), 'id'],
    h2: [...(defaultSchema.attributes?.h2 ?? []), 'id'],
    h3: [...(defaultSchema.attributes?.h3 ?? []), 'id'],
    h4: [...(defaultSchema.attributes?.h4 ?? []), 'id'],
    h5: [...(defaultSchema.attributes?.h5 ?? []), 'id'],
    h6: [...(defaultSchema.attributes?.h6 ?? []), 'id'],
    img: [...(defaultSchema.attributes?.img ?? []), 'src', 'alt', 'title', 'width', 'height'],
    input: [...(defaultSchema.attributes?.input ?? []), 'type', 'checked', 'disabled'],
    pre: [...(defaultSchema.attributes?.pre ?? []), ['className', /^language-[\w-]+$/]],
    span: [...(defaultSchema.attributes?.span ?? []), ['className', /^hljs(?:-[\w-]+)?$/]],
    td: [...(defaultSchema.attributes?.td ?? []), 'align'],
    th: [...(defaultSchema.attributes?.th ?? []), 'align']
  }
}

type MarkdownPluginList = NonNullable<ReactMarkdownOptions['remarkPlugins']>
export const MARKDOWN_REMARK_PLUGINS: MarkdownPluginList = [
  remarkGfm,
  remarkSkipImpossibleGfm,
  remarkAutolinkLiteralProseBoundary,
  remarkCjkFriendly,
  remarkCjkStrikethrough,
  remarkGitHubCallouts,
  remarkLineBreaks,
  remarkGfmTagFilter,
  [remarkFrontmatter, MARKDOWN_FRONT_MATTER_FORMATS],
  // Single dollars follow chat's rule so prices stay prose; remark-math keeps `$$`.
  [remarkMath, { singleDollarTextMath: false }],
  remarkSingleDollarMath,
  remarkPreviewLinks,
  remarkMarkdownDocLinks
]
export const MARKDOWN_REHYPE_NORMALIZATION_PLUGINS: MarkdownPluginList = [
  rehypeNamedAnchorIds,
  [rehypeSanitize, markdownPreviewSanitizeSchema],
  rehypeNormalizePreBreaks,
  rehypeSlug,
  rehypeMarkdownPreviewColumnWidths
]
function isHighlightedCodeElement(element: Element): boolean {
  if (element.tagName !== 'code' || element.children.length === 0) {
    return false
  }
  // rehypePierreHighlight replaces code children exclusively with plain text and span.orca-hl tokens.
  let hasHighlightSpan = false
  for (const child of element.children) {
    if (child.type === 'text') {
      continue
    }
    if (child.type !== 'element' || child.tagName !== 'span') {
      return false
    }
    const className: unknown = child.properties?.className
    const isOrcaHl = Array.isArray(className)
      ? className.includes('orca-hl')
      : typeof className === 'string' && className.split(/\s+/).includes('orca-hl')
    if (!isOrcaHl) {
      return false
    }
    hasHighlightSpan = true
  }
  return hasHighlightSpan
}

function hasMathClass(element: Element): boolean {
  const className: unknown = element.properties?.className
  const classes = Array.isArray(className)
    ? className.map(String)
    : typeof className === 'string'
      ? className.split(/\s+/)
      : []
  return classes.some(
    (token) => token === 'language-math' || token === 'math-display' || token === 'math-inline'
  )
}

type DetachedPreCode = { code: Element; children: ElementContent[] }

function detachHighlightedCodeChildren(node: Root | Element, saved: DetachedPreCode[]): void {
  for (const child of node.children) {
    if (child.type !== 'element') {
      continue
    }
    // Never detach inside an enclosing math scope; KaTeX replaces the scope using its descendant text.
    if (hasMathClass(child)) {
      continue
    }
    if (child.tagName === 'pre') {
      const preHasMathCode = child.children.some(
        (entry) => entry.type === 'element' && entry.tagName === 'code' && hasMathClass(entry)
      )
      if (preHasMathCode) {
        continue
      }
      for (const entry of child.children) {
        if (entry.type === 'element' && isHighlightedCodeElement(entry)) {
          saved.push({ code: entry, children: entry.children })
          entry.children = []
        }
      }
      continue
    }
    detachHighlightedCodeChildren(child, saved)
  }
}

// Keep rehypePierreHighlight before KaTeX for exact semantics, while skipping already-highlighted token spans during KaTeX's tree walk.
function rehypeKatexSkipHighlightedCode() {
  const runKatex = rehypeKatex(MARKDOWN_MATH_KATEX_SETTINGS)
  return (tree: Root, file: Parameters<typeof runKatex>[1]): void => {
    const saved: DetachedPreCode[] = []
    detachHighlightedCodeChildren(tree, saved)
    try {
      runKatex(tree, file)
    } finally {
      for (const entry of saved) {
        entry.code.children = entry.children
      }
    }
  }
}

export const MARKDOWN_REHYPE_MATH_ONLY_EXPANSION_PLUGINS: MarkdownPluginList = [
  rehypeKatexSkipHighlightedCode
]

export const MARKDOWN_REHYPE_EXPANSION_PLUGINS: MarkdownPluginList = [
  rehypePierreHighlight,
  rehypeKatexSkipHighlightedCode
]

// Sanitize raw HTML before math and syntax expansion.
export const MARKDOWN_REHYPE_PLUGINS: MarkdownPluginList = [
  rehypeRaw,
  ...MARKDOWN_REHYPE_NORMALIZATION_PLUGINS,
  ...MARKDOWN_REHYPE_EXPANSION_PLUGINS
]
