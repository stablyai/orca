import type { Nodes } from 'mdast'
import { loadMarkdownParser } from '#shared/markdown/blank-markdown'
import type { ChatConnected } from '#shared/plugins/workers/plugin-chat-protocol'
import { openFence } from '../../connector-cloud/connector-snapshot'
import { closeBlock, CODE_UNITS, UTF8 } from '../../external-conversations/cut-prompt-text'
import { findTextBreak } from '../../local-connectors/text-break'

/** An "@" that a chat app could read as a name, or as everybody; not the one of an e-mail address. */
const PING = /(?<![\p{L}\p{N}_])@(?=[\p{L}\p{N}_])/gu
/** An answer rings nobody by accident: what cannot be seen takes the name from its "@". */
const withoutPings = (text: string): string => text.replace(PING, '@\u200b')

/** Words that are no Markdown, such as a file name or a command. */
export const escapePostText = (text: string): string =>
  withoutPings(text.replace(/[\\`*_~[\]<>#|]/g, '\\$&'))

const FORMATTING_TAG =
  /<!--[^]*?-->|<\/?(?:a|b|blockquote|center|code|del|details|div|em|h[1-6]|hr|i|img|kbd|li|mark|ol|p|pre|s|small|span|strong|sub|summary|sup|table|tbody|td|th|thead|tr|u|ul)(?:\s[^<>]*)?\/?>/gi

/** An answer in the small Markdown every chat app plugin knows: headings, tables, HTML and pictures
 *  become text and links, names ring nobody, the rest stays as it was written. */
export async function toPostMarkdown(markdown: string): Promise<string> {
  try {
    const root = (await loadMarkdownParser()).parse(markdown)
    const text = write(root, markdown, false).trim()
    // Nothing but a picture without an address, or an empty tag.
    return text || withoutPings(markdown)
  } catch (error) {
    // Such as thousands of nested quotes: the answer must still go out.
    console.warn('[chat-apps] could not simplify an answer; sending it as written', error)
    return withoutPings(markdown)
  }
}

const startOf = (node: Nodes): number => node.position?.start.offset ?? 0
const endOf = (node: Nodes): number => node.position?.end.offset ?? 0

function inside(node: Nodes, source: string, inLink: boolean): string {
  if (!('children' in node) || node.children.length === 0) {
    return ''
  }
  let text = ''
  let cursor = startOf(node.children[0]!)
  for (const child of node.children) {
    text += source.slice(cursor, startOf(child)) + write(child, source, inLink)
    cursor = endOf(child)
  }
  return text
}

function write(node: Nodes, source: string, inLink: boolean): string {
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
    const text = inside(node, source, inLink).trim()
    return text && !text.includes('**') ? `**${text}**` : text
  }
  if (node.type === 'table') {
    const [head = [], ...rows] = node.children.map((row) =>
      row.children.map((cell) => inside(cell, source, inLink).trim())
    )
    const lines = rows.flatMap((cells) =>
      cells.flatMap((cell, index) =>
        !cell
          ? []
          : index === 0
            ? [`- ${cell}`]
            : [`  ${head[index] ? `${head[index]}: ` : ''}${cell}`]
      )
    )
    const before = source.slice(source.lastIndexOf('\n', startOf(node) - 1) + 1, startOf(node))
    // Stays in the quote or the list it is in.
    return (lines.length > 0 ? lines : [head.join(', ')]).join(
      `\n${before.replace(/[^>\s]/g, ' ')}`
    )
  }
  if (!('children' in node) || node.children.length === 0) {
    // In a link it could be part of the address.
    return node.type === 'text' && !inLink ? withoutPings(raw) : raw
  }
  const first = node.children[0]!
  const last = node.children.at(-1)!
  return (
    source.slice(startOf(node), startOf(first)) +
    inside(node, source, inLink || node.type === 'link') +
    source.slice(endOf(last), endOf(node))
  )
}

type Unit = typeof UTF8

/** One post and the rest; each has the code block they share closed and opened again. */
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
    const block = openFence(head) ? `${opener}\n` : ''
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
