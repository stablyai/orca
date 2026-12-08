import type { Editor, JSONContent } from '@tiptap/core'
import { decodeHTMLStrict } from 'entities'
import { getSpacingParagraphText, ONLY_NO_BREAK_SPACES } from './rich-markdown-paragraph'

// Literal `&` only parses differently before an entity name, `<` unless spaced (HTML, autolinks, MDX JSX), and `>` at a
// block-quote position or inside a bare URL; a `>` after a space that follows no list marker is neither.
const REDUNDANT_ENTITY = /&amp;(?!#?[A-Za-z0-9]+;|$)|&lt;(?=[ \t])|(?<=[^\s*+\-.)][ \t]+)&gt;/g
const LITERAL_BY_ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }
// Every LF of a run separated only by spaces or tabs would read back as a blank line, which ends the paragraph.
const BLANK_LINE_LF = /\n(?=[ \t]*\n)|(?<=\n[ \t]*)\n/g

// Marked reads a literal CR as a line ending and drops a literal LF at the start or end of a paragraph. A hard break
// renders as `  \n`, so an LF touching one, or ending the text node before it, also reads back as a blank line.
function encodeLineBreaks(text: string, node: JSONContent, parentNode?: JSONContent): string {
  const siblings = parentNode?.content
  const index = siblings?.indexOf(node) ?? -1
  const previous = siblings?.[index - 1]
  const next = siblings?.[index + 1]
  const startsLine =
    index === 0 || previous?.type === 'hardBreak' || Boolean(previous?.text?.endsWith('\n'))
  const endsLine = (index >= 0 && !next) || next?.type === 'hardBreak'
  return text
    .replace(BLANK_LINE_LF, '&#10;')
    .replace(/^\n/, startsLine ? '&#10;' : '\n')
    .replace(/\n$/, endsLine ? '&#10;' : '\n')
    .replace(/\r/g, '&#13;')
}

/** Keep typed `&`, `<` and `>` literal where encoding them cannot change how the Markdown parses. */
export function preserveLiteralProseEntities(editor: Editor): void {
  const manager = editor.markdown!
  // Depends on @tiptap/markdown's private per-text-node encoder and code types; recheck on upgrade.
  const encode: (text: string, node: JSONContent, parentNode?: JSONContent) => string =
    manager['encodeTextForMarkdown'].bind(manager)
  const codeTypes: Set<string> = manager['codeTypes']
  manager['encodeTextForMarkdown'] = (
    text: string,
    node: JSONContent,
    parentNode?: JSONContent
  ): string => {
    const encoded = encode(text, node, parentNode)
    const inCode =
      codeTypes.has(parentNode?.type ?? '') ||
      (node.marks ?? []).some((mark) => codeTypes.has(mark.type))
    if (inCode) {
      return encoded
    }
    // Marked spacing as a bare NBSP would be dropped as whitespace along with its mark, such as a link.
    if (node.marks?.length && ONLY_NO_BREAK_SPACES.test(text)) {
      return '&nbsp;'.repeat(text.length)
    }
    const literal =
      encoded === text
        ? encoded
        : encoded.replace(REDUNDANT_ENTITY, (entity) => LITERAL_BY_ENTITY[entity])
    return /[\n\r]/.test(literal) ? encodeLineBreaks(literal, node, parentNode) : literal
  }
  const serialize: (doc: JSONContent) => string = manager.serialize.bind(manager)
  manager.serialize = (doc: JSONContent): string => {
    const markdown = serialize(doc)
    // @tiptap/markdown treats output of only &nbsp; as an empty document; a spacing paragraph is content.
    return markdown === '' && doc.content?.some((child) => getSpacingParagraphText(child))
      ? manager.renderNodes(doc, doc)
      : markdown
  }
}

const ENTITY_REFERENCE = /&(?:#[0-9]+|#[xX][0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]*);/g
const ENTITY_FOR_TIPTAP_DECODE: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

// @tiptap/markdown decodes only &amp; &lt; &gt; &quot; in text tokens. Decode the rest here, and hand back
// `&`, `<` and `>` as the entities it decodes itself so they never read as markup or as the start of another entity.
export function decodeEntityReferences(text: string): string {
  return text.replace(ENTITY_REFERENCE, (reference) => {
    const decoded = decodeHTMLStrict(reference)
    return decoded === reference ? reference : (ENTITY_FOR_TIPTAP_DECODE[decoded] ?? decoded)
  })
}
