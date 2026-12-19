import { useAppStore } from '@/store/index'
import { encodeBase64Bytes } from '@/lib/base64-bytes'
import { detectLanguage } from '../../../../../../shared/editor-language/editor-language-detect'
import { expandMarkdownImageCarouselsForExport } from '../../document-images/markdown-image-carousel-export'
import { buildMarkdownExportHtml } from './markdown-export-html'
import { holdLocalImageUrl } from '../../document-images/local-image-cache-pinning'
import { pinMermaidColors } from '../../../../../../shared/document-preview/mermaid-diagram'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { MARKDOWN_PREVIEW_HTML_ID_PREFIX } from '../../markdown-preview/render-tree/markdown-preview-plugins'
import { decodeURIComponentOrOriginal } from '#shared/text/lenient-uri-decoding'

export type MarkdownExportPayload = {
  title: string
  html: string
}

// Select only document DOM, excluding preview search and rich-editor toolbars, menus and bubbles.
const DOCUMENT_SUBTREE_SELECTOR = '.ProseMirror, .markdown-body'

// Remove in-document controls from the cloned export subtree.
const UI_ONLY_SELECTORS = [
  '.code-block-copy-btn',
  '.markdown-preview-search',
  '.rich-markdown-search',
  // Keep the explicit class fallback if export-hide attributes are stripped.
  '.markdown-annotation-controls',
  '[data-orca-export-hide]'
]

function basenameWithoutExt(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? filePath
  const dot = base.lastIndexOf('.')
  return dot > 0 ? base.slice(0, dot) : base
}

function findDocumentSubtree(root: ParentNode): Element | null {
  return root.querySelector(DOCUMENT_SUBTREE_SELECTOR)
}

/** Clone the panel’s rendered document without UI; return null for stale files or source-only views. */
export async function getActiveMarkdownExportPayload({
  fileId,
  root
}: {
  fileId: string
  root: ParentNode | null
}): Promise<MarkdownExportPayload | null> {
  if (!root) {
    return null
  }
  const state = useAppStore.getState()
  const activeFile = state.openFiles.find((f) => f.id === fileId)
  if (!activeFile || (activeFile.mode !== 'edit' && activeFile.mode !== 'markdown-preview')) {
    return null
  }
  const language = detectLanguage(activeFile.filePath)
  if (language !== 'markdown') {
    return null
  }

  const subtree = findDocumentSubtree(root)
  if (!subtree || subtree.hasAttribute('data-markdown-preview-incomplete')) {
    return null
  }

  const clone = subtree.cloneNode(true) as Element
  // Diagrams take their colours from the app's stylesheet, which the export document doesn't have.
  const liveDiagrams = subtree.querySelectorAll<SVGSVGElement>('svg.pele')
  const diagrams = liveDiagrams.length ? clone.querySelectorAll<SVGSVGElement>('svg.pele') : []
  liveDiagrams.forEach((svg, index) => pinMermaidColors(svg, diagrams[index]))
  for (const match of clone.querySelectorAll('.rich-markdown-search-match')) {
    match.classList.remove('rich-markdown-search-match')
    match.removeAttribute('data-active')
  }
  await inlineExportImages(subtree, clone)
  resolveExportFragmentLinks(clone)

  const renderedHtml = clone.innerHTML.trim()
  if (!renderedHtml) {
    return null
  }

  const title = basenameWithoutExt(activeFile.relativePath || activeFile.filePath)
  const html = buildMarkdownExportHtml({ title, renderedHtml })
  return { title, html }
}

async function inlineExportImages(subtree: Element, clone: Element): Promise<void> {
  // An image file can change during the export, which would revoke the URL the clone still shows.
  const releases = Array.from(
    clone.querySelectorAll<HTMLImageElement>('img[src^="blob:"]'),
    (image) => holdLocalImageUrl(image.src, 'tile')
  )
  try {
    await expandMarkdownImageCarouselsForExport(subtree, clone, readBlobImageAsDataUrl)
    for (const selector of UI_ONLY_SELECTORS) {
      for (const node of clone.querySelectorAll(selector)) {
        node.remove()
      }
    }
    // Inline renderer-owned blob images because the hidden PDF window cannot resolve their URLs.
    await inlineBlobImageSources(clone)
  } finally {
    releases.forEach((release) => release())
  }
}

// The preview's click handler allows for the sanitizer's id prefix; the export has no handler.
function resolveExportFragmentLinks(root: Element): void {
  const targets = new Set([
    ...Array.from(root.querySelectorAll('[id]'), (node) => node.id),
    ...Array.from(root.querySelectorAll<HTMLAnchorElement>('a[name]'), (anchor) => anchor.name)
  ])
  for (const link of root.querySelectorAll('a[href^="#"]:not([href="#"])')) {
    const fragment = link.getAttribute('href')!.slice(1)
    const names = [fragment, decodeURIComponentOrOriginal(fragment)]
    if (
      !names.some((name) => targets.has(name)) &&
      names.some((name) => targets.has(`${MARKDOWN_PREVIEW_HTML_ID_PREFIX}${name}`))
    ) {
      link.setAttribute('href', `#${MARKDOWN_PREVIEW_HTML_ID_PREFIX}${fragment}`)
    }
  }
}

async function inlineBlobImageSources(root: Element): Promise<void> {
  const images = Array.from(root.querySelectorAll<HTMLImageElement>('img[src^="blob:"]'))
  await Promise.all(
    images.map(async (image) => {
      const src = image.getAttribute('src')
      if (!src) {
        return
      }
      image.setAttribute('src', await readBlobImageAsDataUrl(src))
    })
  )
}

async function readBlobImageAsDataUrl(src: string): Promise<string> {
  try {
    const response = await fetch(src)
    if (!response.ok) {
      throw new Error('Unable to fetch blob image')
    }
    const blob = await response.blob()
    const bytes = new Uint8Array(await blob.arrayBuffer())
    return `data:${blob.type || 'application/octet-stream'};base64,${encodeBase64Bytes(bytes)}`
  } catch (error) {
    const message = errorMessage(error)
    throw new Error(`Failed to inline image for PDF export: ${message}`)
  }
}
