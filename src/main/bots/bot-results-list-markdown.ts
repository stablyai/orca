import type { Definition, Link, LinkReference, RootContent } from 'mdast'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { meetingNoteBody } from '../../shared/bots/bot-chat-documents'

export type ResultLink = { key: string; text: string }

function links(node: RootContent): (Link | LinkReference)[] {
  if (node.type === 'link' || node.type === 'linkReference') {
    return [node]
  }
  return 'children' in node ? node.children.flatMap(links) : []
}

function linkTarget(value: string, file: string): string {
  if (isAbsolute(value) && !value.startsWith('/')) {
    return pathToFileURL(value).href
  }
  return new URL(value.replace(/%(?![0-9a-f]{2})/giu, '%25'), pathToFileURL(file)).href
}

export function readResultsMarkdown(
  file: string,
  source: string
): {
  preamble: string
  entries: ResultLink[]
} {
  const body = meetingNoteBody(source)
  const base = source.length - body.length
  const root = unified().use(remarkParse).parse(body)
  const definitions = new Map<string, Definition>()
  for (const node of root.children) {
    if (node.type === 'definition') {
      definitions.set(node.identifier, node)
    }
  }
  const entries: ResultLink[] = []
  const retained = [source.slice(0, base).trim()]
  for (const block of root.children) {
    const itemBlocks = block.type === 'list' ? block.children : [block]
    for (const item of itemBlocks) {
      const start = item.position?.start.offset ?? 0
      const end = item.position?.end.offset ?? start
      const raw = body.slice(start, end)
      const itemLinks = links(item).flatMap((node) => {
        const target = node.type === 'link' ? node : definitions.get(node.identifier)
        if (!target || target.url.startsWith('#')) {
          return []
        }
        return [{ node, url: target.url, title: target.title }]
      })
      if (itemLinks.length === 0) {
        retained.push(raw)
        continue
      }
      for (const link of itemLinks) {
        const key = linkTarget(link.url, file)
        const from = (link.node.position?.start.offset ?? start) - start
        const to = (link.node.position?.end.offset ?? end) - start
        const labelStart = link.node.children[0]?.position?.start.offset
        const labelEnd = link.node.children.at(-1)?.position?.end.offset
        const label =
          labelStart !== undefined && labelEnd !== undefined
            ? body.slice(labelStart, labelEnd)
            : link.url
        const title = link.title ? ` ${JSON.stringify(link.title)}` : ''
        const replacement = `[${label}](<${key}>${title})`
        const text =
          itemLinks.length > 1
            ? `- ${replacement}`
            : `${raw.slice(0, from)}${replacement}${raw.slice(to)}`
        entries.push({ key, text: /^(?:[-*+]|\d+[.)])\s/u.test(text) ? text : `- ${text}` })
      }
    }
  }
  return { preamble: retained.filter(Boolean).join('\n\n'), entries }
}
