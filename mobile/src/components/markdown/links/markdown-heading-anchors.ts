import type { Heading, Nodes, Root } from 'mdast'
import { decodeURIComponentOrOriginal } from '../../../../../src/shared/text/lenient-uri-decoding'

// What desktop's github-slugger leaves out of a heading's id: everything but letters and other
// alphabetic characters, marks, digits, `_`, `-` and spaces.
const LEFT_OUT = /[^\p{Alpha}\p{M}\p{Nd}\p{Pc} -]/gu

/** The text a heading's id comes from, as desktop's preview reads it: an image adds nothing. */
function idText(node: Nodes): string {
  if (node.type === 'image') {
    return ''
  }
  if ('value' in node) {
    return node.value
  }
  return 'children' in node ? node.children.map(idText).join('') : ''
}

/** The id a heading with this text gets, before any `-1` for a repeat. */
export function headingAnchorId(text: string): string {
  return text.toLowerCase().replace(LEFT_OUT, '').replace(/ /g, '-')
}

/** The heading an in-page link (`#install`) names. Headings get ids in document order, as on
 *  GitHub and desktop: the text in lower case, spaces as `-`, and `-1`, `-2`, … after a repeat. */
export function headingForAnchor(root: Root, anchor: string): Heading | null {
  // A bare `#` names the page, not a heading whose text leaves an empty id (`# 🚀`).
  if (!anchor) {
    return null
  }
  const wanted = new Set([anchor, decodeURIComponentOrOriginal(anchor)])
  const repeats = new Map<string, number>()
  const find = (node: Nodes): Heading | null => {
    if (node.type === 'heading') {
      const base = headingAnchorId(idText(node))
      let id = base
      while (repeats.has(id)) {
        const count = repeats.get(base)! + 1
        repeats.set(base, count)
        id = `${base}-${count}`
      }
      repeats.set(id, 0)
      return wanted.has(id) ? node : null
    }
    for (const child of 'children' in node ? node.children : []) {
      const heading = find(child)
      if (heading) {
        return heading
      }
    }
    return null
  }
  return find(root)
}
