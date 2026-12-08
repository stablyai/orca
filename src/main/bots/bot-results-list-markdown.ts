import type { Definition, Link, LinkReference, RootContent } from 'mdast'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'
import remarkParse from 'remark-parse'
import { unified } from 'unified'
import { getDiskBaselineSignature } from '../../shared/file-write/disk-baseline-signature'

type ResultLink = {
  key: string
  start: number
  end: number
  label: string
  legacyText: string
}

export type ResultItem = {
  start: number
  end: number
  text: string
  kind: 'list' | 'paragraph'
  links: ResultLink[]
}

function links(node: RootContent): (Link | LinkReference)[] {
  if (node.type === 'link' || node.type === 'linkReference') {
    return [node]
  }
  return 'children' in node ? node.children.flatMap(links) : []
}

function linkTarget(value: string, file: string): string | null {
  if (isAbsolute(value) && !value.startsWith('/')) {
    return pathToFileURL(value).href
  }
  try {
    return new URL(value.replace(/%(?![0-9a-f]{2})/giu, '%25'), pathToFileURL(file)).href
  } catch {
    return null
  }
}

export function readResultsMarkdown(file: string, source: string): ResultItem[] {
  const head = /^\uFEFF?---\r?\n[\s\S]*?^---[ \t]*(?:\r?\n|$)/mu.exec(source)
  const base = head?.index === 0 ? head[0].length : source.startsWith('\uFEFF') ? 1 : 0
  const body = source.slice(base)
  const root = unified().use(remarkParse).parse(body)
  const definitions = new Map<string, Definition>()
  for (const node of root.children) {
    if (node.type === 'definition' && !definitions.has(node.identifier)) {
      definitions.set(node.identifier, node)
    }
  }
  const items: ResultItem[] = []
  for (const block of root.children) {
    if (block.type !== 'list' && block.type !== 'paragraph') {
      continue
    }
    for (const item of block.type === 'list' ? block.children : [block]) {
      const offset = item.position?.start.offset ?? 0
      const end = item.position?.end.offset ?? offset
      const lineStart = body.lastIndexOf('\n', offset - 1) + 1
      const start = /^[ \t]*$/u.test(body.slice(lineStart, offset)) ? lineStart : offset
      const found = links(item).flatMap((node) => {
        const target = node.type === 'link' ? node : definitions.get(node.identifier)
        if (!target || target.url.startsWith('#')) {
          return []
        }
        const key = linkTarget(target.url, file)
        if (!key) {
          return []
        }
        const labelStart = node.children[0]?.position?.start.offset
        const labelEnd = node.children.at(-1)?.position?.end.offset
        const label =
          labelStart !== undefined && labelEnd !== undefined
            ? body.slice(labelStart, labelEnd)
            : target.url
        const title = target.title ? ` ${JSON.stringify(target.title)}` : ''
        return [
          {
            key,
            start: (node.position?.start.offset ?? offset) - start,
            end: (node.position?.end.offset ?? offset) - start,
            label,
            legacyText: `[${label}](<${key}>${title})`
          }
        ]
      })
      if (found.length > 0) {
        items.push({
          start: base + start,
          end: base + end,
          text: body.slice(start, end),
          kind: block.type === 'list' ? 'list' : 'paragraph',
          links: found
        })
      }
    }
  }
  return items
}

/** Rebase imported links. Shared-list text itself is kept in its original Markdown spelling. */
export function rebaseResultItem(item: ResultItem, covered: ReadonlySet<string>): string {
  let text = item.text
  const kept = new Set(covered)
  const edits = item.links.map((link) => {
    const text = kept.has(link.key) ? link.label : link.legacyText
    kept.add(link.key)
    return { ...link, text }
  })
  for (const { start, end, text: replacement } of edits.toReversed()) {
    text = text.slice(0, start) + replacement + text.slice(end)
  }
  return text
}

/** Compare old per-link fingerprints when a profile first reads the whole-item index. */
export function previousResultSignatures(item: ResultItem): [string, string][] {
  const indentation = item.text.match(/^[ \t]*/u)?.[0].length ?? 0
  return item.links.map((link) => {
    const text =
      item.links.length > 1
        ? `- ${link.legacyText}`
        : item.text.slice(indentation, link.start) + link.legacyText + item.text.slice(link.end)
    const listText = /^(?:[-*+]|\d+[.)])\s/u.test(text) ? text : `- ${text}`
    return [link.key, getDiskBaselineSignature(listText)]
  })
}
