import type { Editor, JSONContent } from '@tiptap/core'

// Literal `&` only parses differently before an entity name, `<` unless spaced (HTML, autolinks, MDX JSX), and `>` at a
// block-quote position or inside a bare URL; a `>` after a space that follows no list marker is neither.
const REDUNDANT_ENTITY = /&amp;(?!#?[A-Za-z0-9]+;|$)|&lt;(?=[ \t])|(?<=[^\s*+\-.)][ \t]+)&gt;/g
const LITERAL_BY_ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }

/** Keep typed `&`, `<` and `>` literal where encoding them cannot change how the Markdown parses. */
export function preserveLiteralProseEntities(editor: Editor): void {
  const manager = editor.markdown!
  const beforeLink = new WeakMap<JSONContent[], Set<JSONContent>>()
  // Depends on @tiptap/markdown's private per-text-node encoder; recheck on upgrade.
  const encode: (text: string, node: JSONContent, parentNode?: JSONContent) => string =
    manager['encodeTextForMarkdown'].bind(manager)
  manager['encodeTextForMarkdown'] = (
    text: string,
    node: JSONContent,
    parentNode?: JSONContent
  ): string => {
    const encoded = encode(text, node, parentNode)
    const prose =
      encoded === text
        ? encoded
        : encoded.replace(REDUNDANT_ENTITY, (entity) => LITERAL_BY_ENTITY[entity])
    const siblings = parentNode?.content
    if (!siblings || node.marks?.length || !text.endsWith('!')) {
      return prose
    }
    // A literal bang before a link would otherwise turn it into an image.
    let prefixes = beforeLink.get(siblings)
    if (!prefixes) {
      prefixes = new Set()
      for (let i = 1; i < siblings.length; i++) {
        if (siblings[i].marks?.some((mark) => mark.type === 'link')) {
          prefixes.add(siblings[i - 1])
        }
      }
      beforeLink.set(siblings, prefixes)
    }
    return prefixes.has(node) ? prose.replace(/!$/, '\\!') : prose
  }
}
