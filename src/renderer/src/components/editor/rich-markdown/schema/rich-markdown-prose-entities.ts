import type { Editor, JSONContent } from '@tiptap/core'
import { memoizeStringResult } from '../../../../../../shared/collections/string-result-cache'
import { decodeHtmlTextCharacterReferences } from '../../markdown/source-scanning/html-character-reference-decoder'

// Literal `&` only parses differently before an entity name, `<` unless spaced (HTML, autolinks, MDX JSX), and `>` at a
// block-quote position or inside a bare URL; a `>` after a space that follows no list marker is neither.
const REDUNDANT_ENTITY = /&amp;(?!#?[A-Za-z0-9]+;|$)|&lt;(?=[ \t])|(?<=[^\s*+\-.)][ \t]+)&gt;/g
const LITERAL_BY_ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }

export type EncodeText = (text: string, node: JSONContent, parentNode?: JSONContent) => string

/** Keep typed `&`, `<` and `>` literal where encoding them cannot change how the Markdown parses. */
export function preserveLiteralProseEntities(
  editor: Editor,
  keepFormulas = (encodeText: EncodeText): EncodeText => encodeText
): void {
  const manager = editor.markdown!
  // Depends on @tiptap/markdown's private text encoder and mark serializer; recheck on upgrade.
  const encode: EncodeText = manager['encodeTextForMarkdown'].bind(manager)
  const encodeProse: EncodeText = (text, node, parentNode) => {
    const encoded = encode(text, node, parentNode)
    // Unchanged output covers code, whose literal entity text must not be decoded.
    if (encoded === text) {
      return encoded
    }
    const prose = encoded.replace(REDUNDANT_ENTITY, (entity) => LITERAL_BY_ENTITY[entity])
    // Marked unescapes brackets before parsing a link label, turning literal ]( into a nested link.
    // A details summary decodes references before it saves, which would leave a bare ]( there.
    return prose.includes('\\](') &&
      hasMark(node.marks ?? [], 'link') &&
      parentNode?.type !== 'details'
      ? prose.replaceAll('\\](', '&#93;(')
      : prose
  }
  const encodeText = keepFormulas(encodeProse)
  manager['encodeTextForMarkdown'] = (
    text: string,
    node: HeldText,
    parentNode?: JSONContent
  ): string => {
    if (!node.heldEdges || !text.trim()) {
      return encodeText(text, node, parentNode)
    }
    const [start, end] = node.heldEdges
    const inner = text.slice(start ? 1 : 0, end ? -1 : undefined)
    return encodeEdgeSpaces(start) + encodeText(inner, node, parentNode) + encodeEdgeSpaces(end)
  }
  const renderNodes: RenderNodes = manager['renderNodesWithMarkBoundaries'].bind(manager)
  manager['renderNodesWithMarkBoundaries'] = ((nodes, parentNode, separator, level) =>
    renderNodes(
      nodes.map((node) => (losesMarkedEdgeSpaces(node, parentNode) ? holdEdgeSpaces(node) : node)),
      parentNode,
      separator,
      level
    )) satisfies RenderNodes
}

type RenderNodes = (
  nodes: JSONContent[],
  parentNode?: JSONContent,
  separator?: string,
  level?: number
) => string
type HeldText = JSONContent & { heldEdges?: [start: string, end: string] }

/** Tiptap moves edge spaces out of marks before it encodes text, so a letter stands in for those to keep. */
function holdEdgeSpaces(node: JSONContent): HeldText {
  const text = node.text ?? ''
  const lead = text.slice(0, text.length - text.trimStart().length)
  const start = OUTERMOST_WIDE_SPACE.test(lead) ? lead : ''
  const body = text.slice(start.length)
  const trimmed = body.trimEnd()
  // Plain spaces after the last wide one still move out of the mark.
  const end = OUTERMOST_WIDE_SPACE.exec(body.slice(trimmed.length))?.[0] ?? ''
  const rest = body.slice(trimmed.length + end.length)
  return {
    ...node,
    text: (start && 'x') + trimmed + (end && 'x') + rest,
    heldEdges: [start, end]
  }
}

const WIDE_SPACE = /[^\S\t\n\v\f\r ]/g
const OUTERMOST_WIDE_SPACE = /^\s*[^\S\t\n\v\f\r ]/

/** Write no-break and other non-ASCII spaces at the edges as references where parsing would trim them. */
export function encodeEdgeSpaces(markdown: string): string {
  return markdown.replace(/^\s+|(?<!\s)\s+$/g, (run) =>
    run.replace(WIDE_SPACE, (space) => `&#${space.charCodeAt(0)};`)
  )
}

/** Tiptap moves edge spaces out of a mark, and drops the mark from text that is only spaces. */
function losesMarkedEdgeSpaces(node: JSONContent, parentNode?: JSONContent): boolean {
  const marks = node.marks ?? []
  if (
    !node.text ||
    marks.length === 0 ||
    node.text === node.text.trim() ||
    hasMark(marks, 'code')
  ) {
    return false
  }
  // A details summary is this node's only direct text, and its renderer escapes every `&` again.
  if (parentNode?.type === 'details') {
    return false
  }
  const siblings = parentNode?.content ?? []
  const index = siblings.indexOf(node)
  // `**` cannot open or close between a letter and the `&` or `;` of a reference.
  return (
    hasMark(marks, 'link') ||
    !(
      /[\p{L}\p{N}]$/u.test(siblings[index - 1]?.text ?? '') ||
      /^[\p{L}\p{N}]/u.test(siblings[index + 1]?.text ?? '')
    )
  )
}

function hasMark(marks: NonNullable<JSONContent['marks']>, type: string): boolean {
  return marks.some((mark) => mark.type === type)
}

const ENTITY_REFERENCE = /&(?:#[0-9]+|#[xX][0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]*);/g
// Decoded, these could start a paragraph, math, an underline, a bare link or an image, and the serializer cannot escape them.
const UNESCAPABLE_SYNTAX = /^[\t\n\f\r $@:./!+]$/
const ENTITY_FOR_TIPTAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

/** Tiptap decodes only numeric references, `&amp;`, `&lt;`, `&gt;` and `&quot;`; decode every other one in prose. */
export function decodeProseEntities(text: string): string {
  return text.replace(ENTITY_REFERENCE, decodeProseReference)
}

// Each decode parses an HTML template, and documents repeat the same few references.
const decodeProseReference = memoizeStringResult((reference: string): string => {
  const decoded = decodeHtmlTextCharacterReferences(reference)
  // An unknown name can still decode a legacy prefix, such as `&copycat;`, which leaves its `;`.
  if (UNESCAPABLE_SYNTAX.test(decoded) || (decoded.length > 1 && decoded.endsWith(';'))) {
    // Tiptap decodes numeric references too, so it must see these as text.
    return `&amp;${reference.slice(1)}`
  }
  return ENTITY_FOR_TIPTAP[decoded] ?? decoded
}, 512)
