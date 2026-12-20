import type { Nodes } from 'mdast'
import remarkGfm from 'remark-gfm'
import remarkParse from 'remark-parse'
import { unified } from 'unified'

export const CONTEXT_WINDOW_CHARS = 64

export type ReplyLinkOccurrence = {
  label: string
  href: string
  unitBefore: string
  unitAfter: string
  docBefore: string
  docAfter: string
}

export type ReplyLinkIndex = {
  uniqueHrefByLabel: Map<string, string>
  occurrencesByLabel: Map<string, ReplyLinkOccurrence[]>
  previousByLabel: Map<string, ReplyLinkOccurrence[]>
}

export type ReplyLinkBufferContext = {
  rowBefore: string
  rowAfter: string
  unitBufBefore: string
  unitBufAfter: string
  docBufBefore: string
  docBufAfter: string
}

const parser = unified().use(remarkParse).use(remarkGfm)
const LINE_START_BULLET = /^[ \t]*(?:[•●⏺◦▪▫‣]\s*|[-*+]\s)/gm
const BOX_DRAWING_VERTICAL = /[│┃║┆┇┊┋|]/g
const REPLY_DIVIDER_LINE = /^[\s─━═┌┐└┘├┤┬┴┼╭╮╰╯╞╡╪╟╢╬╔╗╚╝╠╣╦╩+-]*$/
const BLOCK_SEPARATED = new Set(['root', 'blockquote', 'list', 'listItem', 'table', 'tableRow'])
const UNIT_NODES = new Set(['tableRow', 'paragraph', 'heading', 'blockquote', 'listItem'])

export const normalizeReplyContextText = (raw: string): string =>
  raw.replace(LINE_START_BULLET, ' ').replace(BOX_DRAWING_VERTICAL, ' ').replace(/\s+/g, ' ').trim()

export const isReplyDividerLine = (raw: string): boolean => REPLY_DIVIDER_LINE.test(raw)

type PendingLink = {
  label: string
  href: string
  start: number
  end: number
  unit?: [string, string]
}
type FlatResult = { text: string; links: PendingLink[] }

const clipAround = (text: string, start: number, end: number): [string, string] => [
  normalizeReplyContextText(text.slice(0, start)).slice(-CONTEXT_WINDOW_CHARS),
  normalizeReplyContextText(text.slice(end)).slice(0, CONTEXT_WINDOW_CHARS)
]

function mergeParts(children: FlatResult[], separator: string): FlatResult {
  const parts: string[] = []
  const links: PendingLink[] = []
  let offset = 0
  for (const child of children) {
    if (!child.text) {
      continue
    }
    if (separator && parts.length > 0) {
      parts.push(separator)
      offset += separator.length
    }
    for (const link of child.links) {
      links.push({ ...link, start: link.start + offset, end: link.end + offset })
    }
    parts.push(child.text)
    offset += child.text.length
  }
  return { text: parts.join(''), links }
}

function stampUnit(result: FlatResult): FlatResult {
  for (const link of result.links) {
    link.unit ??= clipAround(result.text, link.start, link.end)
  }
  return result
}

function flatten(node: Nodes): FlatResult {
  if (node.type === 'text' || node.type === 'inlineCode' || node.type === 'code') {
    return { text: node.value, links: [] }
  }
  if (node.type === 'image' || node.type === 'break') {
    return { text: node.type === 'image' ? (node.alt ?? '') : ' ', links: [] }
  }
  if (node.type === 'link') {
    const label = mergeParts(node.children.map(flatten), '').text
    return {
      text: label,
      links: label ? [{ label, href: node.url, start: 0, end: label.length }] : []
    }
  }
  if (!('children' in node)) {
    return { text: '', links: [] }
  }
  if (node.type === 'list') {
    const start = node.start ?? 1
    return mergeParts(
      node.children.map((item, idx) => {
        const ordinal = node.ordered ? [{ text: `${start + idx}. `, links: [] }] : []
        const parts = item.children.map((child, i) =>
          i === 0 && child.type === 'paragraph'
            ? stampUnit(mergeParts([...ordinal, ...child.children.map(flatten)], ''))
            : flatten(child)
        )
        return stampUnit(mergeParts(parts, ' '))
      }),
      ' '
    )
  }
  const merged = mergeParts(node.children.map(flatten), BLOCK_SEPARATED.has(node.type) ? ' ' : '')
  return UNIT_NODES.has(node.type) ? stampUnit(merged) : merged
}

function extractOccurrences(markdown: string): Map<string, ReplyLinkOccurrence[]> {
  const flat = flatten(parser.parse(markdown))
  const byLabel = new Map<string, ReplyLinkOccurrence[]>()
  for (const { label, href, start, end, unit } of flat.links) {
    const [unitBefore, unitAfter] = unit ?? ['', '']
    const [docBefore, docAfter] = clipAround(flat.text, start, end)
    const list = byLabel.get(label) ?? []
    list.push({ label, href, unitBefore, unitAfter, docBefore, docAfter })
    byLabel.set(label, list)
  }
  return byLabel
}

export function buildReplyLinkIndex(message: string, previousReply?: string): ReplyLinkIndex {
  const occurrencesByLabel = extractOccurrences(message)
  const previousByLabel =
    previousReply?.includes('](') && previousReply !== message
      ? extractOccurrences(previousReply)
      : new Map<string, ReplyLinkOccurrence[]>()
  const uniqueHrefByLabel = new Map<string, string>()
  for (const [label, occurrences] of occurrencesByLabel) {
    const firstHref = occurrences[0]?.href
    if (
      firstHref !== undefined &&
      occurrences.every((occ) => occ.href === firstHref) &&
      !previousByLabel.get(label)?.some((occ) => occ.href !== firstHref)
    ) {
      uniqueHrefByLabel.set(label, firstHref)
    }
  }
  return { uniqueHrefByLabel, occurrencesByLabel, previousByLabel }
}

type MatchResult = { status: 'none' | 'ambiguous' } | { status: 'matched'; href: string }

export function resolveReplyLinkByContext(
  label: string,
  index: ReplyLinkIndex,
  ctx: ReplyLinkBufferContext
): string | null {
  const unique = index.uniqueHrefByLabel.get(label)
  if (unique !== undefined) {
    return unique
  }
  const candidates = index.occurrencesByLabel.get(label)
  if (!candidates?.length) {
    return null
  }
  const competing = index.previousByLabel.get(label) ?? []
  const match = (predicate: (occ: ReplyLinkOccurrence) => boolean): MatchResult => {
    const hits = candidates.filter(predicate)
    if (!hits.length) {
      return { status: 'none' }
    }
    const { href } = hits[0]
    const conflict =
      hits.some((occ) => occ.href !== href) ||
      competing.some((prev) => prev.href !== href && predicate(prev))
    return conflict ? { status: 'ambiguous' } : { status: 'matched', href }
  }

  const tier1 = match(
    (occ) =>
      Boolean(occ.unitBefore || occ.unitAfter) &&
      (occ.unitBefore ? ctx.unitBufBefore.endsWith(occ.unitBefore) : ctx.rowBefore === '') &&
      (occ.unitAfter ? ctx.unitBufAfter.startsWith(occ.unitAfter) : ctx.rowAfter === '')
  )
  if (tier1.status === 'matched') {
    return tier1.href
  }
  const tier2 = match(
    (occ) =>
      Boolean(occ.docBefore || occ.docAfter) &&
      (!occ.docBefore || ctx.docBufBefore.endsWith(occ.docBefore)) &&
      (!occ.docAfter || ctx.docBufAfter.startsWith(occ.docAfter))
  )
  if (tier2.status === 'matched') {
    return tier2.href
  }
  if (tier2.status === 'ambiguous' || tier1.status !== 'none' || ctx.rowBefore.length < 3) {
    return null
  }
  const prefix = `${ctx.rowBefore} `
  const tier3 = match(
    (occ) =>
      (occ.unitBefore === ctx.rowBefore || occ.unitBefore.startsWith(prefix)) &&
      (occ.unitAfter
        ? ctx.rowAfter === '' || ctx.rowAfter.startsWith(occ.unitAfter)
        : ctx.rowAfter === '')
  )
  return tier3.status === 'matched' ? tier3.href : null
}
