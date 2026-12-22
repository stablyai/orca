import type { Editor, JSONContent } from '@tiptap/core'

// Literal `&` only parses differently before an entity name, `<` unless spaced (HTML, autolinks, MDX JSX), and `>` at a
// block-quote position or inside a bare URL; a `>` after a space that follows no list marker is neither.
const REDUNDANT_ENTITY = /&amp;(?!#?[A-Za-z0-9]+;|$)|&lt;(?=[ \t])|(?<=[^\s*+\-.)][ \t]+)&gt;/g
const LITERAL_BY_ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }

// The part of a bare url the parser always links: up to an unmatched parenthesis or trailing punctuation. Backslashes in
// it count as url text, so an escape there breaks the link. `*` stays escaped: it could close bold or italic around it.
const BARE_URL =
  /(?<![\p{L}\p{N}])(?:https?:\/\/|www\.)(?=[\p{L}\p{N}])(?:[^\s<()]|\([^\s<()]*\))*(?:[^\s<()?!.,:;*_'"~&\\]|\([^\s<()]*\))/giu
const ESCAPED_URL_CHARACTER = /\\([_[\]~])/g
// Inside a link label nothing is linked, and inside struck text `~` could close it, so both need every escape.
const ESCAPED_URL_MARKS = new Set(['link', 'strike'])

/** Keep typed `&`, `<`, `>` and bare urls literal where encoding them cannot change how the Markdown parses. */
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
    const encoded = encode(text, node, parentNode)
    // Unchanged output covers code, whose literal entity text must not be decoded.
    if (encoded === text) {
      return encoded
    }
    const prose = encoded.replace(REDUNDANT_ENTITY, (entity) => LITERAL_BY_ENTITY[entity])
    return node.marks?.some((mark) => ESCAPED_URL_MARKS.has(mark.type))
      ? prose
      : prose.replace(BARE_URL, (url) => url.replace(ESCAPED_URL_CHARACTER, '$1'))
  }
}
