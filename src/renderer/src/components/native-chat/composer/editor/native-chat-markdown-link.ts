import { markdownNodes, shownText } from './markdown/native-chat-composer-markdown-syntax'
import { caretPlace, insideLine, linkLabel, pairTakesHold } from './native-chat-markdown-places'
import { edit, type MarkdownFormatEdit } from './native-chat-markdown-line-prefix'
import { blockLines, literalValues, MARKS } from './native-chat-markdown-literal-lines'

const LINK_TARGET = 'https://'
const LINK_LABEL = 'text'
// A web or mail address alone, as a link's target takes it: no spaces or angle brackets.
const LINK_ADDRESS = /^(?:https?:\/\/[^\s<>]+|mailto:[^\s<>]+)$/i

/** A link at the caret, or around the selection: selected words become its label and the address
 *  is selected to type; a selected address becomes its target and the label is selected instead. */
export function linkEdit(text: string, start: number, end: number): MarkdownFormatEdit {
  if (start === end) {
    const [link, nodes] = [`[${LINK_LABEL}](${LINK_TARGET})`, markdownNodes(text)]
    // Like a style's pair, the link goes after the line's markers and its item's indent.
    const at = caretPlace(text, start, nodes) ?? -1
    const next = markdownNodes(text.slice(0, at) + link + text.slice(at))
    // After a backslash, in a code span or a link's address, the brackets would be characters;
    // before indented code the link would end it, and above `---` it would make a heading.
    const kept = at >= 0 && literalValues(next, MARKS) === literalValues(nodes, MARKS)
    return kept && pairTakesHold(text, at, ['[', `](${LINK_TARGET})`], 'link')
      ? edit(at, at, link, at + 1, at + 1 + LINK_LABEL.length)
      : edit(start, start, '', start, end)
  }
  // On one line the link goes after the heading, list or quote markers.
  const nodes = markdownNodes(text)
  const [from, to] = text.slice(start, end).includes('\n')
    ? [start, end]
    : insideLine(text, start, end, nodes)
  const selected = text.slice(from, Math.max(from, to))
  const made = (label: string, target: string, address: string | null): string | null => {
    const link = `[${label}](${target})`
    const next = text.slice(0, from) + link + text.slice(to)
    // Inside code, or across blocks, the brackets would only be characters; a blank label shows
    // nothing to click, and across lines the link must not end HTML or code or make a heading.
    const after = markdownNodes(next)
    const linked = after.some(
      (node) =>
        node.type === 'link' &&
        node.position!.start.offset === from &&
        (address === null || node.url === address)
    )
    const same =
      label.trim() !== '' &&
      literalValues(after, MARKS) === literalValues(nodes, MARKS) &&
      blockLines(after, true) === blockLines(nodes, true)
    // Past the address the link shows its label, and nothing else may change.
    const shown = address ? text.slice(0, from) + label + text.slice(to) : text
    return linked && same && shownText(next) === shownText(shown) ? link : null
  }
  if (LINK_ADDRESS.test(selected)) {
    // Escaped, so the parser decodes `&amp;` or `\_` back to what was selected; bare, or in angle
    // brackets where a lone parenthesis would end it.
    const target = selected.replace(/[&\\]/g, (char) => (char === '&' ? '&amp;' : '\\\\'))
    const link = made(LINK_LABEL, target, selected) ?? made(LINK_LABEL, `<${target}>`, selected)
    if (link) {
      return edit(from, to, link, from + 1, from + 1 + LINK_LABEL.length)
    }
  }
  const label = linkLabel(selected)
  const link = made(label, LINK_TARGET, null)
  if (!link) {
    return edit(start, start, '', start, end)
  }
  const targetStart = from + label.length + 3
  return edit(from, to, link, targetStart, targetStart + LINK_TARGET.length)
}
