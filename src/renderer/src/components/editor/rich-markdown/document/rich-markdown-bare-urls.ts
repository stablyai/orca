import type { JSONContent } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { findProseUrlEnd, splitAtProseUrlTerminators } from '#shared/text/prose-url-boundary'
import { isGfmAutolinkText } from '../links/rich-markdown-link-mark'

// A bare url up to an unmatched parenthesis or trailing punctuation, and the underscores right after it. GitHub links
// `www.` only in lowercase and after a space, `*`, `_`, `~` or `(`.
const BARE_URL =
  /(?:(?<![A-Za-z\d])https?:\/\/|(?<![^\s*_~(])www\.)(?=[A-Za-z\d])(?:[^\s<()]|\([^\s<()]*\))*(?:[^\s<()?!.,:;*_'"~&\\]|\([^\s<()]*\))(?:\\_)*/g
const URL_ESCAPE = /\\\\|\\([_[\]~])/g
// GitHub does not link a url with an underscore in its host name, so there only underscores inside a word are safe.
const UNDERSCORED_HOST = /^(?:https?:\/\/)?[^/?#]*\\_/
const WORD_UNDERSCORE = /\\\\|\\(_)(?=[\p{L}\p{N}])(?<=[\p{L}\p{N}]\\_)/gu

/** Backslashes count as text inside a bare url, so an escape there breaks the link. */
export function unescapeBareUrls(encoded: string, node: JSONContent, parent?: JSONContent): string {
  // Code has no escapes, and inside a link's label no url is linked.
  if (
    parent?.type === 'codeBlock' ||
    node.marks?.some(({ type }) => type === 'link' || type === 'code')
  ) {
    return encoded
  }
  const startsLine = !node.marks?.length && parent?.content?.[0] === node
  return splitAtProseUrlTerminators(encoded)
    .map((piece, index) =>
      piece.replace(BARE_URL, (url, offset: number) => {
        // At the start of a piece, CJK punctuation or the end of other text comes before it.
        const unlinkedWww =
          url.startsWith('www.') &&
          ((offset === 0 && (index > 0 || !startsLine)) ||
            // The preview reads this as an email address.
            /^[^/?#]*@/.test(url))
        // The preview ends a url before `][`, and reads `[a](b)` in one as a link.
        const splitInPreview = /\\\](?:\\\[|\()/.test(piece.slice(offset, offset + url.length + 1))
        // A `*` could close bold or italic around the url, so a url with one keeps every escape.
        if (unlinkedWww || splitInPreview || url.includes('\\*')) {
          return url
        }
        return url.replace(
          UNDERSCORED_HOST.test(url) ? WORD_UNDERSCORE : URL_ESCAPE,
          (escaped, character) => character ?? escaped
        )
      })
    )
    .join('')
}

function textBeside(node: JSONContent | undefined): string {
  // Any other inline node may touch the url.
  return node?.type === 'hardBreak' ? '\n' : (node?.text ?? (node ? '-' : ''))
}

// Written without escapes, these could close formatting around a url or be read as an entity.
const NEEDS_ESCAPE = /[*\\<>`]|~~|&#?\w+;/

/** Drops a link mark where the bare text links to the same target. With `verbatim`, collects the texts to write without
 * escapes, and keeps the link of any other. */
export function writeAutolinksBare(node: JSONContent, verbatim?: Set<JSONContent>): void {
  node.content?.forEach((child, index, siblings) => {
    writeAutolinksBare(child, verbatim)
    const { text, marks } = child
    const attrs = marks?.find(({ type }) => type === 'link')?.attrs
    if (
      !attrs ||
      attrs.title ||
      !text ||
      !['', 'http://', 'mailto:'].some((prefix) => attrs.href === prefix + text) ||
      !isGfmAutolinkText(text) ||
      (verbatim && NEEDS_ESCAPE.test(text)) ||
      marks?.some(({ type }) => type === 'code') ||
      /[\w.+-]$/.test(textBeside(siblings[index - 1]))
    ) {
      return
    }
    const line = text + textBeside(siblings[index + 1]) + textBeside(siblings[index + 2])
    const end = findProseUrlEnd(line)
    const run = end === -1 ? line : line.slice(0, end)
    // An email ends where its domain does, so a port, path or possessive can follow it.
    const endsLink =
      attrs.href === `mailto:${text}`
        ? !/^\.*[\w@+-]/.test(line.slice(text.length))
        : run.startsWith(text) && /^[)"'.,;:!?]*$/.test(run.slice(text.length))
    if (endsLink) {
      child.marks = marks?.filter(({ type }) => type !== 'link')
      verbatim?.add(child)
    }
  })
}

/** What a block says, apart from what an escape in a bare url adds: its backslash, and a different link around it. */
export function contentWithoutUrlEscapes(block: ProseMirrorNode): string {
  const parts = [JSON.stringify([block.type.name, block.attrs])]
  let previousMarks: string | undefined
  block.descendants((node, _pos, parent) => {
    if (!node.isText) {
      previousMarks = undefined
      parts.push(JSON.stringify([node.type.name, node.attrs]))
      return
    }
    const isCode = parent?.type.spec.code || node.marks.some((mark) => mark.type.spec.code)
    const text = isCode ? node.text! : node.text!.replaceAll('\\', '')
    const marks = JSON.stringify(
      node.marks.filter(
        ({ type, attrs }) =>
          type.name !== 'link' || (attrs.href !== node.text && attrs.href !== `http://${node.text}`)
      )
    )
    if (text && marks !== previousMarks) {
      parts.push(marks)
      previousMarks = marks
    }
    parts.push(text)
  })
  return parts.join('')
}
