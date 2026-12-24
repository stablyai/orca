import type { Editor, JSONContent } from '@tiptap/core'
import { memoizeStringResult } from '../../../../../../shared/collections/string-result-cache'
import { splitAtProseUrlTerminators } from '../../../../../../shared/text/prose-url-boundary'
import { decodeHtmlTextCharacterReferences } from '../../markdown/source-scanning/html-character-reference-decoder'

// Literal `&` only parses differently before an entity name, `<` unless spaced (HTML, autolinks, MDX JSX), and `>` at a
// block-quote position or inside a bare URL; a `>` after a space that follows no list marker is neither.
const REDUNDANT_ENTITY = /&amp;(?!#?[A-Za-z0-9]+;|$)|&lt;(?=[ \t])|(?<=[^\s*+\-.)][ \t]+)&gt;/g
const LITERAL_BY_ENTITY: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>' }

// What every reader links, up to an unmatched parenthesis or trailing punctuation, and any `_` or `~` right after it.
const BARE_URL =
  /(?:(?<![a-z\d])https?:\/\/|(?<![\p{L}\p{N}])www\.)(?=[a-z\d-])(?:[^\s<()]|\([^\s<()]*\))*(?:[^\s<()?!.,:;*_'"~&\\]|\([^\s<()]*\))(?:\\[_~])*/giu
// `\\` and `\*` stay: `*` could close bold or italic around the url. So does a final `[`, which could join a link after it.
const URL_ESCAPE = /\\\\|\\([_\]~]|\[(?!$))/g
// GitHub does not link a url with an underscore in its host name, so there only underscores inside a word are safe.
const UNDERSCORED_HOST = /^(?:https?:\/\/)?[^/?#]*\\_/i
const WORD_UNDERSCORE = /\\\\|\\(_)(?=[\p{L}\p{N}])(?<=[\p{L}\p{N}]\\_)/gu
// Inside a link label no url is linked, and inside struck text `~` could close it.
const ESCAPED_URL_MARKS = new Set(['link', 'strike'])

/** Backslashes count as text inside a bare url, so an escape there breaks the link. */
function unescapeBareUrls(markdown: string): string {
  if (!/:\/\/|www\./i.test(markdown)) {
    return markdown
  }
  let urls = 0
  let looseMarks = false
  const unescaped = splitAtProseUrlTerminators(markdown)
    .map((piece) =>
      piece.replace(BARE_URL, (url) => {
        urls++
        looseMarks ||= /[_~]$/.test(url)
        // `[[name]]` would become a document link.
        return url.includes('\\[\\[')
          ? url
          : url.replace(
              UNDERSCORED_HOST.test(url) ? WORD_UNDERSCORE : URL_ESCAPE,
              (escaped, character) => character ?? escaped
            )
      })
    )
    .join('')
  // A `_` or `~` that ends a url is read as text and could pair with one in another url.
  return looseMarks && urls > 1 ? markdown : unescaped
}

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
    const encoded = encode(text, node, parentNode)
    // Unchanged output covers code, whose literal entity text must not be decoded.
    const prose =
      encoded === text
        ? encoded
        : encoded.replace(REDUNDANT_ENTITY, (entity) => LITERAL_BY_ENTITY[entity])
    const keepsEscapes =
      encoded === text || node.marks?.some((mark) => ESCAPED_URL_MARKS.has(mark.type))
    const urls = keepsEscapes ? prose : unescapeBareUrls(prose)
    return losesMarkedEdgeSpaces(node, parentNode) ? encodeEdgeSpaces(urls) : urls
  }
}

const WIDE_SPACE = /[^\S\t\n\v\f\r ]/g

/** Write no-break and other non-ASCII spaces at the edges as references where parsing would trim them. */
export function encodeEdgeSpaces(markdown: string): string {
  return markdown.replace(/^\s+|(?<!\s)\s+$/g, (run) =>
    run.replace(WIDE_SPACE, (space) => `&#${space.charCodeAt(0)};`)
  )
}

/** Tiptap moves edge spaces out of a mark, and drops the mark from text that is only spaces. */
function losesMarkedEdgeSpaces(node: JSONContent, parentNode?: JSONContent): boolean {
  const marks = node.marks ?? []
  if (marks.length === 0 || node.text === node.text?.trim() || hasMark(marks, 'code')) {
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

/** Tiptap decodes only `&amp;`, `&lt;`, `&gt;` and `&quot;`; decode every other reference in prose. */
export function decodeProseEntities(text: string): string {
  return text.replace(ENTITY_REFERENCE, decodeProseReference)
}

// Each decode parses an HTML template, and documents repeat the same few references.
const decodeProseReference = memoizeStringResult((reference: string): string => {
  const decoded = decodeHtmlTextCharacterReferences(reference)
  // An unknown name can still decode a legacy prefix, such as `&copycat;`, which leaves its `;`.
  if (UNESCAPABLE_SYNTAX.test(decoded) || (decoded.length > 1 && decoded.endsWith(';'))) {
    return reference
  }
  return ENTITY_FOR_TIPTAP[decoded] ?? decoded
}, 512)
