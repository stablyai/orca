import { posix } from 'node:path'
import {
  knowledgeMarkdown as markdown,
  boundedKnowledgeMarkdown
} from './knowledge-markdown-parser'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import { knowledgeRecordRedirects } from './knowledge-record-redirects'

export type KnowledgeLinkResolution = {
  href: string
  status: 'resolved' | 'missing' | 'ambiguous'
  id?: string
}
export type KnowledgeLinkGraph = {
  pages: Map<string, KnowledgeRecord>
  neighbours: Map<string, Set<string>>
  links: Map<string, KnowledgeLinkResolution[]>
  resolve: (href: string, from: string) => KnowledgeLinkResolution | undefined
}
const graphs = new WeakMap<KnowledgeCatalog, KnowledgeLinkGraph>()

export function knowledgeAuthoredHrefs(body: string): string[] {
  let generated = false
  const tokens = markdown.lexer(boundedKnowledgeMarkdown(body)).filter((token) => {
    if (
      token.type === 'html' &&
      /^\s*<!--\s*(?:knowledge:)?backlinks:start\s*-->\s*$/i.test(token.raw)
    ) {
      generated = true
      return false
    }
    if (
      token.type === 'html' &&
      /^\s*<!--\s*(?:knowledge:)?backlinks:end\s*-->\s*$/i.test(token.raw)
    ) {
      generated = false
      return false
    }
    return !generated
  })
  const hrefs = new Set<string>()
  void markdown.walkTokens(tokens, (token) => {
    if (token.type === 'image') {
      token.tokens = []
    } else if (token.type === 'wikilink') {
      hrefs.add(`#wiki=${encodeURIComponent(String(token.target))}`)
    } else if (token.type === 'link') {
      hrefs.add(token.href)
    }
  })
  return [...hrefs]
}

function normalized(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
}

export function knowledgeLinkGraph(
  catalog: KnowledgeCatalog,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>
): KnowledgeLinkGraph {
  const cached = graphs.get(catalog)
  if (cached) {
    return cached
  }
  const redirects = knowledgeRecordRedirects(catalog, guards)
  const current = new Map(catalog.current.map((record) => [record.metadata.id, record]))
  const pages = new Map(
    catalog.current
      .filter((record) => record.metadata.kind === 'page')
      .map((record) => [record.metadata.id, record])
  )
  const neighbours = new Map([...pages.keys()].map((id) => [id, new Set<string>()]))
  const paths = new Map<string, Set<string>>()
  const names = new Map<string, Set<string>>()
  const ids = new Map<string, string>()
  const add = (map: Map<string, Set<string>>, name: string, id: string) => {
    const key = normalized(name)
    const matches = map.get(key) ?? new Set<string>()
    matches.add(id)
    map.set(key, matches)
  }
  for (const record of catalog.records) {
    const id = current.has(record.metadata.id)
      ? record.metadata.id
      : redirects.get(record.metadata.id)?.metadata.id
    if (!id) {
      continue
    }
    ids.set(record.metadata.id, id)
    add(paths, record.path.replace(/\.md$/i, ''), id)
    for (const name of [
      record.metadata.title,
      posix.basename(record.path, '.md'),
      ...(record.metadata.aliases ?? [])
    ]) {
      add(names, name, id)
    }
  }
  const resolve = (href: string, from: string): KnowledgeLinkResolution | undefined => {
    const wiki = href.startsWith('#wiki=')
    if (!wiki && (/^(?:[a-z][a-z0-9+.-]*:|\/|#)/i.test(href) || !/\.md(?:#.*)?$/i.test(href))) {
      return undefined
    }
    let target: string
    try {
      target = decodeURIComponent(wiki ? href.slice(6) : href.split('#')[0]!).split('#')[0]!
    } catch {
      target = ''
    }
    if (
      !target ||
      target.includes('\\') ||
      [...target].some((character) => character.charCodeAt(0) < 32) ||
      /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target)
    ) {
      return { href, status: 'missing' }
    }
    const candidates =
      wiki && !target.startsWith('.')
        ? [target, posix.join(posix.dirname(from), target)]
        : [posix.join(posix.dirname(from), target)]
    const matches = new Set<string>()
    let safePath = false
    for (const candidate of candidates) {
      const path = posix.normalize(candidate)
      if (path === '..' || path.startsWith('../')) {
        continue
      }
      safePath = true
      for (const id of paths.get(normalized(path.replace(/\.md$/i, ''))) ?? []) {
        matches.add(id)
      }
    }
    if (!safePath) {
      return { href, status: 'missing' }
    }
    if (!matches.size) {
      const id = ids.get(posix.basename(target).replace(/\.md$/i, ''))
      if (id) {
        matches.add(id)
      }
    }
    if (!matches.size && wiki && !target.includes('/')) {
      for (const id of names.get(normalized(target.replace(/\.md$/i, ''))) ?? []) {
        matches.add(id)
      }
    }
    return {
      href,
      status: matches.size === 1 ? 'resolved' : matches.size ? 'ambiguous' : 'missing',
      ...(matches.size === 1 ? { id: [...matches][0]! } : {})
    }
  }
  const links = new Map<string, KnowledgeLinkResolution[]>()
  for (const record of catalog.current) {
    const resolved = knowledgeAuthoredHrefs(record.body).flatMap(
      (href) => resolve(href, record.path) ?? []
    )
    links.set(record.metadata.id, resolved)
    if (!pages.has(record.metadata.id)) {
      continue
    }
    for (const link of resolved) {
      if (link.id && link.id !== record.metadata.id && pages.has(link.id)) {
        neighbours.get(record.metadata.id)!.add(link.id)
        neighbours.get(link.id)!.add(record.metadata.id)
      }
    }
  }
  const graph = { pages, neighbours, links, resolve }
  graphs.set(catalog, graph)
  return graph
}
