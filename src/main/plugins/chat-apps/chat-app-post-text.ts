import type { Nodes, Table } from 'mdast'
import { loadMarkdownParser } from '#shared/markdown/blank-markdown'
import type { ChatConnected } from '#shared/plugins/workers/plugin-chat-protocol'
import { openFence } from '../../connector-cloud/connector-snapshot'
import { closeBlock, CODE_UNITS, UTF8 } from '../../external-conversations/cut-prompt-text'
import { findTextBreak } from '../../local-connectors/text-break'
import {
  checkTags,
  markTags,
  type NameOf,
  quietFirstTag,
  quietTags,
  seenText,
  startWithTags,
  unmarkTags,
  withoutSigns
} from './chat-app-tags'

/** An "@" that a chat app could read as a name, or as everybody; not the one of an e-mail address. */
const PING = /(?<![\p{L}\p{N}_])@(?=[\p{L}\p{N}_])/gu
/** An answer rings nobody by accident: what cannot be seen takes the name from its "@". */
const withoutPings = (text: string): string => text.replace(PING, '@\u200b')

/** Words that are no Markdown, such as a file name or a command. */
export const escapePostText = (text: string): string =>
  withoutPings(text.replace(/[\\`*_~[\]<>#|]/g, '\\$&'))

const FORMATTING_TAG =
  /<!--[^]*?-->|<\/?(?:a|b|blockquote|center|code|del|details|div|em|h[1-6]|hr|i|img|kbd|li|mark|ol|p|pre|s|small|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr|u|ul)(?:\s[^<>]*)?\/?>/gi

/** What the app shows besides the simple text. `nameOf`: whom a tag may ring there, else nobody. */
type Shows = Pick<ChatConnected['limits']['text'], 'rich'> & { nameOf?: NameOf }
/** `isAddress`: the text of a bare link is no words. */
type Place = Shows & { inLink?: true; isAddress?: boolean }

/** An answer in the small Markdown every chat app plugin knows: what the app cannot show of headings,
 *  tables, HTML and pictures becomes text and links, names ring nobody, the rest stays as written.
 *  Tags that may ring are still marked: see `takeTags`. */
async function toPostMarkdown(written: string, shows: Shows): Promise<string> {
  const markdown = withoutSigns(written)
  try {
    const source = markTags(markdown)
    const root = (await loadMarkdownParser()).parse(source)
    const text = unmarkTags(write(root, source, shows)).trim()
    // Nothing but a picture without an address, or an empty tag.
    return text || withoutPings(markdown)
  } catch (error) {
    // Such as thousands of nested quotes: the answer must still go out.
    console.warn('[chat-apps] could not simplify an answer; sending it as written', error)
    return withoutPings(markdown)
  }
}

const ALIGNED = { none: '---', left: ':--', center: ':-:', right: '--:' }

const startOf = (node: Nodes): number => node.position?.start.offset ?? 0
const endOf = (node: Nodes): number => node.position?.end.offset ?? 0

function inside(node: Nodes, source: string, place: Place): string {
  if (!('children' in node) || node.children.length === 0) {
    return ''
  }
  let text = ''
  let cursor = startOf(node.children[0]!)
  for (const child of node.children) {
    text += source.slice(cursor, startOf(child)) + write(child, source, place)
    cursor = endOf(child)
  }
  return text
}

function writeTable(node: Table, source: string, place: Place): string[] {
  const [head = [], ...rows] = node.children.map((row) =>
    row.children.map((cell) =>
      inside(cell, source, place)
        .trim()
        .replace(/\s*\n\s*/g, ' ')
    )
  )
  if (place.rich?.includes('tables')) {
    const line = (cells: readonly string[]) => `| ${cells.join(' | ')} |`
    const marks = head.map((_, index) => ALIGNED[node.align?.[index] ?? 'none'])
    return [line(head), line(marks), ...rows.map(line)]
  }
  const lines = rows.flatMap((cells) =>
    cells.flatMap((cell, index) =>
      !cell
        ? []
        : index === 0
          ? [`- ${cell}`]
          : [`  ${head[index] ? `${quietTags(head[index])}: ` : ''}${cell}`]
    )
  )
  return lines.length > 0 ? lines : [head.join(', ')]
}

function write(node: Nodes, source: string, place: Place): string {
  const raw = source.slice(startOf(node), endOf(node))
  if (node.type === 'html') {
    const text = raw.replace(/<br\s*\/?>/gi, '\n').replace(FORMATTING_TAG, '')
    return checkTags(withoutPings(text), undefined)
  }
  if (node.type === 'image') {
    const label = node.alt ? withoutPings(node.alt) : node.url
    return place.inLink ? label : `[${label}](${node.url})`
  }
  if (node.type === 'heading') {
    const text = inside(node, source, place).trim()
    if (text && place.rich?.includes('headings')) {
      return `${'#'.repeat(node.depth)} ${text.replace(/\s*\n\s*/g, ' ')}`
    }
    return text && !text.includes('**') ? `**${text}**` : text
  }
  if (node.type === 'table') {
    const before = source.slice(source.lastIndexOf('\n', startOf(node) - 1) + 1, startOf(node))
    // Stays in the quote or the list it is in.
    return writeTable(node, source, place).join(`\n${before.replace(/[^>\s]/g, ' ')}`)
  }
  if (!('children' in node) || node.children.length === 0) {
    // A bare address must stay as it is.
    return node.type === 'text' && !place.isAddress
      ? checkTags(withoutPings(raw), place.nameOf)
      : raw
  }
  const inner: Place =
    node.type === 'link'
      ? { ...place, nameOf: undefined, inLink: true, isAddress: !raw.startsWith('[') }
      : node.type === 'blockquote'
        ? { ...place, nameOf: undefined }
        : place
  const first = node.children[0]!
  const last = node.children.at(-1)!
  return (
    source.slice(startOf(node), startOf(first)) +
    inside(node, source, inner) +
    source.slice(endOf(last), endOf(node))
  )
}

type Unit = typeof UTF8

/** Of the table that a cut at `cut` would part: where it and the row there begin, and its head. */
function tableAt(text: string, cut: number): { start: number; row: number; head: string } | null {
  const lineAt = (at: number) => text.lastIndexOf('\n', at - 1) + 1
  const row = text[cut] === '\n' ? cut + 1 : lineAt(cut)
  let start = row
  while (start > 0 && text.startsWith('|', lineAt(start - 1))) {
    start = lineAt(start - 1)
  }
  const head = /^\|.*\n\|(?: :?-+:? \|)+\n/.exec(text.slice(start))?.[0]
  return head && text.startsWith('|', row) ? { start, row, head } : null
}

/** One post and the rest; each has the code block they share closed and opened again, or the head of
 *  their table. */
function split(text: string, max: number, unit: Unit): [string, string] {
  for (let room = max; room > 0;) {
    const start = unit.start(text, room)
    let cut = findTextBreak(text, start.length)
    let head = text.slice(0, cut).trimEnd()
    const fence = openFence(head)
    const opener = fence ? head.slice(openingLine(head)).split('\n')[0]! : ''
    if (opener && head.endsWith(opener) && openingLine(head) > 0) {
      // Nothing of the block would be in this post.
      cut = openingLine(head)
      head = text.slice(0, cut).trimEnd()
    }
    let block = openFence(head) ? `${opener}\n` : ''
    const table = block ? null : tableAt(text, cut)
    if (table && table.row > table.start + table.head.length) {
      cut = table.row
      block = quietTags(table.head)
    } else {
      cut = table && table.start > 0 ? table.start : cut
    }
    head = text.slice(0, cut).trimEnd()
    const rest = `${block}${text.slice(cut).replace(block ? /^\n/ : /^\s*\n|^ /, '')}`
    const shown = closeBlock(head)
    const over = unit.size(shown) - max
    if (over <= 0) {
      if (head && rest.length < text.length) {
        return [shown, rest]
      }
      break
    }
    room -= over
  }
  // So little room that a code block or a tag cannot be kept whole.
  const quiet = quietFirstTag(text)
  if (quiet !== text) {
    return split(quiet, max, unit)
  }
  const start = unit.start(text, max) || String.fromCodePoint(text.codePointAt(0)!)
  return [start, text.slice(start.length)]
}

/** Where the last code block of a text begins that ends inside one. */
function openingLine(text: string): number {
  let at = text.length
  do {
    at = text.lastIndexOf('\n', at - 1)
  } while (at > 0 && openFence(text.slice(0, at)))
  return at + 1
}

/** A first row too long to stand under the head of its table becomes text with the names of the
 *  columns; the rest of the table follows. */
function withRowThatFits(text: string, max: number, unit: Unit): string {
  const head = tableAt(text, 0)?.head
  const [row = '', ...rest] = head ? text.slice(head.length).split('\n') : []
  if (!head || !row.startsWith('|') || unit.size(head + row) <= max) {
    return text
  }
  const cellsOf = (line: string) =>
    line
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim().replaceAll('\\|', '|'))
  const names = cellsOf(head.split('\n')[0]!)
  const words = cellsOf(row).map((cell, index) => `${index ? '  ' : '- '}${names[index]}: ${cell}`)
  const more = rest[0]?.startsWith('|') ? `\n${quietTags(head)}` : ''
  return `${words.join('\n')}\n${more}${rest.join('\n')}`.trimEnd()
}

/** `text` in posts that the chat app takes. */
export function cutPosts(
  text: string,
  { max, countIn }: ChatConnected['limits']['text']
): string[] {
  const plain = countIn === 'bytes' ? UTF8 : CODE_UNITS
  // What stands between the signs of a tag is not in the post.
  const unit: Unit = {
    size: (part) => plain.size(seenText(part)),
    start: (part, room) => startWithTags(part, plain.start(seenText(part), room).length)
  }
  const posts: string[] = []
  let rest = text
  while (unit.size(rest) > max) {
    rest = withRowThatFits(rest, max, unit)
    if (unit.size(rest) <= max) {
      break
    }
    const [post, left] = split(rest, max, unit)
    posts.push(post)
    rest = left
  }
  return [...posts, rest].filter((post) => post.trim())
}

/** A text as Markdown in posts that the app takes. `nameOf`: only for what the assistant itself wrote;
 *  nothing else may ring somebody. */
export async function toPosts(
  text: string,
  limits: ChatConnected['limits']['text'],
  nameOf?: NameOf
): Promise<string[]> {
  const shows = { rich: limits.rich, ...(limits.mentions && nameOf ? { nameOf } : {}) }
  return cutPosts(await toPostMarkdown(text, shows), limits)
}

/** With everything that stands in it, also what Markdown would hide. */
export const postsAsWritten = (text: string, limits: ChatConnected['limits']['text']): string[] =>
  cutPosts(withoutPings(withoutSigns(text)), limits)

/** For a post that got too long in the format of the app; null when there is nothing left to cut. */
export function halvePost(text: string): string[] | null {
  const halves = cutPosts(text, {
    max: Math.ceil(seenText(text).length / 2),
    countIn: 'characters'
  })
  return halves.length > 1 ? halves : null
}
