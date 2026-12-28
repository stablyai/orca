import type { Nodes, Table } from 'mdast'
import { loadMarkdownParser } from '#shared/markdown/blank-markdown'
import type { ChatConnected } from '#shared/plugins/workers/plugin-chat-protocol'
import { openFence } from '../../connector-cloud/connector-snapshot'
import { closeBlock, CODE_UNITS, UTF8 } from '../../external-conversations/cut-prompt-text'
import { findTextBreak } from '../../local-connectors/text-break'
import { type NameOf, TAG_IN_TEXT, withoutTagLabels, writeTag } from './chat-app-tags'

/** An "@" that a chat app could read as a name, or as everybody; not the one of an e-mail address. */
const PING = /(?<![\p{L}\p{N}_])@(?=[\p{L}\p{N}_])/gu
/** An answer rings nobody by accident: what cannot be seen takes the name from its "@". */
const withoutPings = (text: string): string => text.replace(PING, '@\u200b')

/** Words that are no Markdown, such as a file name or a command. */
export const escapePostText = (text: string): string =>
  withoutPings(text.replace(/[\\`*_~[\]<>#|]/g, '\\$&'))

const FORMATTING_TAG =
  /<!--[^]*?-->|<\/?(?:a|b|blockquote|center|code|del|details|div|em|h[1-6]|hr|i|img|kbd|li|mark|ol|p|pre|s|small|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr|u|ul)(?:\s[^<>]*)?\/?>/gi

/** What the app shows besides the simple text, and whom a tag may ring there. */
type Shows = Pick<ChatConnected['limits']['text'], 'rich' | 'mentions'> & { nameOf: NameOf }
type Place = Shows & { inLink?: true; quiet?: true }

/** An answer in the small Markdown every chat app plugin knows: what the app cannot show of headings,
 *  tables, HTML and pictures becomes text and links, only tags ring, the rest stays as written. */
export async function toPostMarkdown(markdown: string, shows: Shows): Promise<string> {
  try {
    // The bar before a name would end the cell of a table.
    const source = withoutTagLabels(markdown, shows.nameOf)
    const root = (await loadMarkdownParser()).parse(source)
    const text = write(root, source, shows).trim()
    // Nothing but a picture without an address, or an empty tag.
    return text || withoutPings(markdown)
  } catch (error) {
    // Such as thousands of nested quotes: the answer must still go out.
    console.warn('[chat-apps] could not simplify an answer; sending it as written', error)
    return withoutPings(markdown)
  }
}

const ALIGNED = { none: '---', left: ':--', center: ':-:', right: '--:' }

function writeTags(raw: string, place: Place): string {
  return raw
    .split(TAG_IN_TEXT)
    .map((part, index) => {
      const { text, rings } = index % 2 ? writeTag(part, place) : { text: part, rings: false }
      // In a link it could be part of the address.
      return rings || (place.inLink && index % 2 === 0) ? text : withoutPings(text)
    })
    .join('')
}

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
          : [`  ${head[index] ? `${head[index]}: ` : ''}${cell}`]
    )
  )
  return lines.length > 0 ? lines : [head.join(', ')]
}

function write(node: Nodes, source: string, place: Place): string {
  const { inLink } = place
  const raw = source.slice(startOf(node), endOf(node))
  if (node.type === 'html') {
    const text = raw.replace(/<br\s*\/?>/gi, '\n').replace(FORMATTING_TAG, '')
    return inLink ? text : withoutPings(text)
  }
  if (node.type === 'image') {
    const label = node.alt || node.url
    return inLink ? label : `[${label}](${node.url})`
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
    return node.type === 'text' ? writeTags(raw, place) : raw
  }
  if (node.type === 'link' && node.url.startsWith('person:')) {
    // Only Orca makes these.
    return inside(node, source, place)
  }
  const inner: Place =
    node.type === 'link'
      ? { ...place, inLink: true, quiet: true }
      : node.type === 'blockquote'
        ? { ...place, quiet: true }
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
    if (table && (table.start > 0 || table.row > table.head.length)) {
      const isParted = table.row > table.start + table.head.length
      cut = isParted ? table.row : table.start
      head = text.slice(0, cut).trimEnd()
      block = isParted ? table.head : ''
    }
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
  // So little room that a code block cannot be kept whole.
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

/** `text` in posts that the chat app takes. */
export function cutPosts(
  text: string,
  { max, countIn }: ChatConnected['limits']['text']
): string[] {
  const unit = countIn === 'bytes' ? UTF8 : CODE_UNITS
  const posts: string[] = []
  let rest = text
  while (unit.size(rest) > max) {
    const [post, left] = split(rest, max, unit)
    posts.push(post)
    rest = left
  }
  return [...posts, rest].filter((post) => post.trim())
}

/** For a post that got too long in the format of the app; null when there is nothing left to cut. */
export function halvePost(text: string): string[] | null {
  const halves = cutPosts(text, { max: Math.ceil(text.length / 2), countIn: 'characters' })
  return halves.length > 1 ? halves : null
}
