import type { MarkdownDocument } from '../../../../../../shared/file-listing/file-document'
import { slug as slugMarkdownHeading } from 'github-slugger'
import { composeQuickOpenText } from '../../../../../../shared/quick-open/quick-open-path-search'
import { markMarkdownDocumentListUsed } from './markdown-document-list-use'
import { parseMarkdownWikiImage } from '@/lib/editor/markdown/markdown-wiki-images'

export const MARKDOWN_DOC_LINK_PREFIX = '#orca-doc-link='

type MarkdownTextNode = { type: 'text'; value: string }

type MarkdownLinkNode = {
  type: 'link'
  url: string
  title: null
  children: MarkdownTextNode[]
}

type MarkdownNode = {
  type: string
  value?: string
  children?: MarkdownNode[]
  position?: { start: { offset?: number }; end: { offset?: number } }
}

type MarkdownImageNode = {
  type: 'image'
  url: string
  alt: string
  data: { hProperties: { width?: number; height?: number } }
}

export type MarkdownDocLinkTextPart =
  | { type: 'text'; value: string }
  | { type: 'docLink'; target: string; label: string }

export type ParsedMarkdownDocLink = {
  target: string
  label: string
  alias: string | null
}

type MarkdownDocumentKeyMaps = {
  byName: Map<string, MarkdownDocument[]>
  byRelativePath: Map<string, MarkdownDocument[]>
  byRelativePathWithoutExtension: Map<string, MarkdownDocument[]>
}

export type MarkdownDocumentIndex = MarkdownDocumentKeyMaps & {
  documents: readonly MarkdownDocument[]
  // Why: macOS lists note names as stored, often decomposed (NFD), while link targets are typed
  // composed (NFC). A key that changes when composed is indexed here again under the composed key.
  composed: MarkdownDocumentKeyMaps
}

export type MarkdownDocLinkResolution =
  | { status: 'resolved'; document: MarkdownDocument; heading: string | null }
  | { status: 'missing' }
  | { status: 'ambiguous'; matches: MarkdownDocument[] }

export function stripMarkdownExtension(value: string): string {
  const lower = value.toLowerCase()
  for (const extension of ['.markdown', '.mdx', '.md']) {
    if (lower.endsWith(extension)) {
      return value.slice(0, -extension.length)
    }
  }
  return value
}

export function getMarkdownDocCompletionTarget(
  { relativePath }: MarkdownDocument,
  defaultTarget: string
): string {
  // The parser treats the first pipe as the alias separator and rejects brackets.
  return defaultTarget.includes('#') && !/[[\]|]/.test(relativePath) ? relativePath : defaultTarget
}

export function getMarkdownDocLinkAnchor(heading: string | null): string | null {
  return heading ? slugMarkdownHeading(heading) : null
}

function normalizeDocLinkKey(value: string): string {
  const normalized = value.trim().toLowerCase()
  return normalized.replace(/^(?:\.\/)+/, '')
}

// Why: a POSIX name may contain a literal backslash, so try it exactly first. A typed backslash
// can also be a Windows separator; normalize the folded key again to strip a '.\' prefix.
function getDocLinkKeyCandidates(target: string): string[] {
  const key = normalizeDocLinkKey(target)
  return key.includes('\\') ? [key, normalizeDocLinkKey(key.replaceAll('\\', '/'))] : [key]
}

function addIndexedDocument(
  map: Map<string, MarkdownDocument[]>,
  key: string,
  document: MarkdownDocument
): void {
  const existing = map.get(key)
  if (existing) {
    existing.push(document)
  } else {
    map.set(key, [document])
  }
}

function resolveMatches(matches: MarkdownDocument[] | undefined): MarkdownDocLinkResolution | null {
  if (!matches) {
    return null
  }
  return matches.length === 1
    ? { status: 'resolved', document: matches[0], heading: null }
    : { status: 'ambiguous', matches }
}

function createMarkdownDocumentKeyMaps(): MarkdownDocumentKeyMaps {
  return {
    byName: new Map<string, MarkdownDocument[]>(),
    byRelativePath: new Map<string, MarkdownDocument[]>(),
    byRelativePathWithoutExtension: new Map<string, MarkdownDocument[]>()
  }
}

function addComposedDocument(
  map: Map<string, MarkdownDocument[]>,
  key: string,
  document: MarkdownDocument
): void {
  const composedKey = composeQuickOpenText(key)
  if (composedKey !== key) {
    addIndexedDocument(map, composedKey, document)
  }
}

// Why: the editor, the preview and the rich doc-link decorations each need the index of the same
// listing; building it once per listing offsets the composed keys added for decomposed names.
const indexByDocuments = new WeakMap<readonly MarkdownDocument[], MarkdownDocumentIndex>()

export function getMarkdownDocumentIndex(
  documents: readonly MarkdownDocument[]
): MarkdownDocumentIndex {
  let index = indexByDocuments.get(documents)
  if (!index) {
    index = createMarkdownDocumentIndex(documents)
    indexByDocuments.set(documents, index)
  }
  return index
}

function createMarkdownDocumentIndex(
  documents: readonly MarkdownDocument[]
): MarkdownDocumentIndex {
  const { byName, byRelativePath, byRelativePathWithoutExtension } = createMarkdownDocumentKeyMaps()
  const composed = createMarkdownDocumentKeyMaps()

  for (const document of documents) {
    const nameKey = normalizeDocLinkKey(document.name)
    const relativePathKey = normalizeDocLinkKey(document.relativePath)
    const extensionlessKey = normalizeDocLinkKey(stripMarkdownExtension(document.relativePath))
    addIndexedDocument(byName, nameKey, document)
    addIndexedDocument(byRelativePath, relativePathKey, document)
    addIndexedDocument(byRelativePathWithoutExtension, extensionlessKey, document)
    addComposedDocument(composed.byName, nameKey, document)
    addComposedDocument(composed.byRelativePath, relativePathKey, document)
    addComposedDocument(composed.byRelativePathWithoutExtension, extensionlessKey, document)
  }

  return { documents, byName, byRelativePath, byRelativePathWithoutExtension, composed }
}

function resolveDocLinkKey(
  normalizedTarget: string,
  getMatches: (map: keyof MarkdownDocumentKeyMaps, key: string) => MarkdownDocument[] | undefined
): MarkdownDocLinkResolution | null {
  const extensionlessTarget = stripMarkdownExtension(normalizedTarget)

  // Prefer exact paths so guide.md remains unambiguous when guide.mdx shares its extensionless key.
  const relativeWithExtension = resolveMatches(getMatches('byRelativePath', normalizedTarget))
  if (relativeWithExtension) {
    return relativeWithExtension
  }

  const relativeWithoutExtension = resolveMatches(
    getMatches('byRelativePathWithoutExtension', extensionlessTarget)
  )
  if (relativeWithoutExtension) {
    return relativeWithoutExtension
  }

  return normalizedTarget.includes('/')
    ? null
    : resolveMatches(getMatches('byName', extensionlessTarget))
}

function getComposedDocLinkMatches(
  index: MarkdownDocumentIndex,
  map: keyof MarkdownDocumentKeyMaps,
  key: string
): MarkdownDocument[] | undefined {
  const matches = index[map].get(key)
  const composed = index.composed[map].get(key)
  return matches && composed ? [...matches, ...composed] : (matches ?? composed)
}

function resolveDocLinkDocument(
  target: string,
  index: MarkdownDocumentIndex
): MarkdownDocLinkResolution {
  for (const candidate of getDocLinkKeyCandidates(target)) {
    // Why: compose only after an exact miss so coexisting NFC and NFD files keep their typed spelling.
    const resolution =
      resolveDocLinkKey(candidate, (map, key) => index[map].get(key)) ??
      resolveDocLinkKey(composeQuickOpenText(candidate), (map, key) =>
        getComposedDocLinkMatches(index, map, key)
      )
    if (resolution) {
      return resolution
    }
  }
  return { status: 'missing' }
}

export function resolveMarkdownDocLink(
  target: string,
  index: MarkdownDocumentIndex
): MarkdownDocLinkResolution {
  markMarkdownDocumentListUsed(index.documents)
  const hashIndex = target.indexOf('#')
  // Why: an extension-qualified path can name a literal hash without changing bare heading links.
  // Completion inserts the full relative path for hash filenames, so only that key is read literally.
  if (hashIndex !== -1 && stripMarkdownExtension(target) !== target) {
    for (const candidate of getDocLinkKeyCandidates(target)) {
      const literal = resolveMatches(
        index.byRelativePath.get(candidate) ??
          getComposedDocLinkMatches(index, 'byRelativePath', composeQuickOpenText(candidate))
      )
      if (literal) {
        return literal
      }
    }
  }

  const documentTarget = hashIndex > 0 ? target.slice(0, hashIndex) : target
  const resolution = resolveDocLinkDocument(documentTarget, index)
  const heading = hashIndex === -1 ? '' : target.slice(hashIndex + 1).trim()
  return resolution.status === 'resolved' && heading ? { ...resolution, heading } : resolution
}

export function parseMarkdownDocLink(rawTarget: string): ParsedMarkdownDocLink | null {
  if (/[[\]]/.test(rawTarget)) {
    return null
  }
  const separatorIndex = rawTarget.indexOf('|')
  const target =
    separatorIndex === -1 ? rawTarget.trim() : rawTarget.slice(0, separatorIndex).trim()
  const alias = separatorIndex === -1 ? null : rawTarget.slice(separatorIndex + 1).trim() || null

  if (!target || /[\r\n]/.test(target) || (alias !== null && /[\r\n]/.test(alias))) {
    return null
  }
  if (separatorIndex !== -1 && alias === null) {
    return null
  }

  return {
    target,
    alias,
    label: alias ?? target
  }
}

export function getMarkdownDocLinkTarget(rawTarget: string): string | null {
  return parseMarkdownDocLink(rawTarget)?.target ?? null
}

export function formatMarkdownDocLinkBody(target: string, alias?: string | null): string {
  return alias ? `${target}|${alias}` : target
}

export function formatMarkdownDocLink(target: string, alias?: string | null): string {
  return `[[${formatMarkdownDocLinkBody(target, alias)}]]`
}

export function splitMarkdownDocLinkText(value: string): MarkdownDocLinkTextPart[]
export function splitMarkdownDocLinkText(
  value: string,
  sourceText: string | undefined
): (MarkdownDocLinkTextPart | MarkdownImageNode)[]
export function splitMarkdownDocLinkText(
  value: string,
  sourceText?: string
): (MarkdownDocLinkTextPart | MarkdownImageNode)[] {
  const parts: (MarkdownDocLinkTextPart | MarkdownImageNode)[] = []
  let textStart = 0
  let searchFrom = 0
  let sourceSearchFrom = 0
  let end = -1

  while (searchFrom < value.length) {
    const start = value.indexOf('[[', searchFrom)
    if (start === -1) {
      break
    }

    end = end < start + 2 ? value.indexOf(']]', start + 2) : end
    if (end === -1) {
      break
    }

    const body = value.slice(start + 2, end)
    const image =
      sourceText !== undefined && value[start - 1] === '!' ? parseMarkdownWikiImage(body) : null
    if (image && sourceText !== undefined) {
      const raw = value.slice(start - 1, end + 2)
      const sourceStart = sourceText.indexOf(raw, sourceSearchFrom)
      if (sourceStart !== -1) {
        sourceSearchFrom = sourceStart + raw.length
        let slash = sourceStart
        while (sourceText[slash - 1] === '\\') {
          slash -= 1
        }
        if ((sourceStart - slash) % 2 === 0) {
          if (start - 1 > textStart) {
            parts.push({ type: 'text', value: value.slice(textStart, start - 1) })
          }
          parts.push({
            type: 'image',
            url: image.src,
            alt: image.alt,
            data: {
              hProperties: { width: image.width, height: image.height }
            }
          })
          textStart = end + 2
        }
      }
      searchFrom = end + 2
      continue
    }
    const link = parseMarkdownDocLink(body)
    if (!link) {
      searchFrom = start + (value[start + 2] === '[' ? 1 : 2)
      continue
    }

    if (start > textStart) {
      parts.push({ type: 'text', value: value.slice(textStart, start) })
    }
    parts.push({ type: 'docLink', target: link.target, label: link.label })
    textStart = searchFrom = end + 2
  }

  if (textStart < value.length) {
    parts.push({ type: 'text', value: value.slice(textStart) })
  }

  return parts.length === 0 ? [{ type: 'text', value }] : parts
}

export function createMarkdownDocLinkHref(target: string): string {
  return `${MARKDOWN_DOC_LINK_PREFIX}${encodeURIComponent(target)}`
}

export function parseMarkdownDocLinkHref(href: string | undefined): string | null {
  if (!href?.startsWith(MARKDOWN_DOC_LINK_PREFIX)) {
    return null
  }
  try {
    return decodeURIComponent(href.slice(MARKDOWN_DOC_LINK_PREFIX.length))
  } catch {
    return null
  }
}

function createDocLinkNode(target: string, label: string): MarkdownLinkNode {
  return {
    type: 'link',
    url: createMarkdownDocLinkHref(target),
    title: null,
    children: [{ type: 'text', value: label }]
  }
}

function transformChildren(node: MarkdownNode, source: string | undefined): void {
  if (!node.children || node.type === 'link' || node.type === 'image') {
    return
  }

  const nextChildren: MarkdownNode[] = []
  for (const child of node.children) {
    if (child.type === 'text' && child.value !== undefined) {
      const position = child.position
      const sourceText = position && source?.slice(position.start.offset, position.end.offset)
      for (const part of splitMarkdownDocLinkText(child.value, sourceText)) {
        nextChildren.push(
          part.type === 'docLink' ? createDocLinkNode(part.target, part.label) : part
        )
      }
    } else {
      transformChildren(child, source)
      nextChildren.push(child)
    }
  }

  node.children = nextChildren
}

export function remarkMarkdownDocLinks(): (
  tree: MarkdownNode,
  file?: { toString(): string }
) => void {
  return (tree, file) => transformChildren(tree, file?.toString())
}
