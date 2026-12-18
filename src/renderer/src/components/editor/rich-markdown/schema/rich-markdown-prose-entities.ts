import type { Editor, JSONContent } from '@tiptap/core'
import { decodeHtmlTextCharacterReferences } from '../../markdown/source-scanning/html-character-reference-decoder'

// Literal `&` only parses differently before an entity name, `<` unless spaced (HTML, autolinks, MDX JSX), and `>` at a
// block-quote position or inside a bare URL; a `>` after a space that follows no list marker is neither.
const REDUNDANT_ENTITY = /&amp;(?!#?[A-Za-z0-9]+;|$)|&lt;(?=[ \t])|(?<=[^\s*+\-.)][ \t]+)&gt;/g
const LITERAL_BY_ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }

/** Keep typed `&`, `<` and `>` literal where encoding them cannot change how the Markdown parses. */
export function preserveLiteralProseEntities(editor: Editor): void {
  const manager = editor.markdown!
  // Depends on @tiptap/markdown's private per-text-node encoder; recheck on upgrade.
  const encode: (text: string, node: JSONContent, parentNode?: JSONContent) => string =
    manager['encodeTextForMarkdown'].bind(manager)
  manager['encodeTextForMarkdown'] = (
    text: string,
    node: JSONContent,
    parentNode?: JSONContent
  ): string => {
    // Tiptap drops marks from whitespace-only text, which would lose a link labelled `&nbsp;`.
    if (/^\u00a0+$/.test(text) && node.marks?.length === 1 && node.marks[0].type === 'link') {
      return '&nbsp;'.repeat(text.length)
    }
    // The serializer counts raw or `&nbsp;` spacing as an empty document, and trimming removes it.
    if (
      /^\u00a0+$/.test(text) &&
      !node.marks?.length &&
      parentNode?.type === 'paragraph' &&
      parentNode.content?.length === 1
    ) {
      return '&#160;'.repeat(text.length)
    }
    const encoded = encode(text, node, parentNode)
    // Unchanged output covers code, whose literal entity text must not be decoded.
    return encoded === text
      ? encoded
      : encoded.replace(REDUNDANT_ENTITY, (entity) => LITERAL_BY_ENTITY[entity])
  }
}

const ENTITY_REFERENCE = /&(?:#[0-9]+|#[xX][0-9A-Fa-f]+|[A-Za-z][A-Za-z0-9]*);/g
// Decoded ASCII whitespace would change how the saved Markdown parses.
const ASCII_WHITESPACE = /^[\t\n\f\r ]$/
const ENTITY_FOR_TIPTAP: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;' }

/** Tiptap decodes only `&amp;`, `&lt;`, `&gt;` and `&quot;`; decode every other reference in prose. */
export function decodeProseEntities(text: string): string {
  return text.replace(ENTITY_REFERENCE, (reference) => {
    const decoded = decodeHtmlTextCharacterReferences(reference)
    // An unknown name can still decode a legacy prefix, such as `&copycat;`, which leaves its `;`.
    if (ASCII_WHITESPACE.test(decoded) || (decoded.length > 1 && decoded.endsWith(';'))) {
      return reference
    }
    return ENTITY_FOR_TIPTAP[decoded] ?? decoded
  })
}
