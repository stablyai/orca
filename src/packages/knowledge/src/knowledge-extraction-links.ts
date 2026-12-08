import { posix } from 'node:path'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import { knowledgeLinkSpans } from './knowledge-markdown-link-spans'
import type { KnowledgeLinkGraph } from './knowledge-markdown-links'
import type { KnowledgeSection } from './knowledge-page-budget'

export function knowledgeRelativeHref(from: string, to: string): string {
  return posix.relative(posix.dirname(from), to).split('/').map(encodeURIComponent).join('/')
}

function documentLinks(body: string, path: string, graph: KnowledgeLinkGraph) {
  return knowledgeLinkSpans(body).map((link) => {
    const resolved = graph.resolve(link.href, path)
    return {
      ...link,
      id: resolved?.id,
      key: resolved?.id ? `id:${resolved.id}` : `${resolved?.status ?? 'external'}:${link.href}`
    }
  })
}

export function carryKnowledgeSectionLinks(
  source: KnowledgeRecord,
  section: KnowledgeSection,
  destinationPath: string,
  catalog: readonly KnowledgeRecord[],
  graph: KnowledgeLinkGraph
) {
  const links = documentLinks(source.body, source.path, graph).filter(
    (link) => link.start >= section.start && link.start < section.end
  )
  const byId = new Map(catalog.map((record) => [record.metadata.id, record]))
  let text = source.body.slice(section.start, section.end)
  for (const link of links.toReversed()) {
    const target = link.id ? byId.get(link.id) : undefined
    const authored =
      target && link.inline && link.verbatim
        ? /^(\s*)(<[^<>\n]*>|\S+)([\s\S]*)$/.exec(link.raw.slice(link.label.length + 3, -1))
        : undefined
    if (!target || !authored || graph.resolve(link.href, destinationPath)?.id === link.id) {
      continue
    }
    if (link.start + link.raw.length > section.end) {
      throw new Error('Knowledge section cuts through a link; use a whole heading section')
    }
    const hash = link.href.indexOf('#')
    const href = `${knowledgeRelativeHref(destinationPath, target.path)}${hash === -1 ? '' : link.href.slice(hash)}`
    const at = link.start - section.start
    text = `${text.slice(0, at)}[${link.label}](${authored[1]}<${href}>${authored[3]})${text.slice(at + link.raw.length)}`
  }
  return { text, links, linked: new Set(links.flatMap((link) => link.id ?? [])) }
}

export function verifyKnowledgeSectionLinks(
  moved: ReturnType<typeof carryKnowledgeSectionLinks>,
  before: { source: KnowledgeRecord; destination?: KnowledgeRecord; graph: KnowledgeLinkGraph },
  after: { source: KnowledgeRecord; destination: KnowledgeRecord; graph: KnowledgeLinkGraph },
  section: KnowledgeSection,
  stubEnd: number,
  appended: number
): void {
  const keys = (links: ReturnType<typeof documentLinks>, start = 0, end = Infinity) =>
    links.filter((link) => link.start >= start && link.start < end).map((link) => link.key)
  const same = (left: string[], right: string[]) => JSON.stringify(left) === JSON.stringify(right)
  const original = documentLinks(before.source.body, before.source.path, before.graph)
  const source = documentLinks(after.source.body, after.source.path, after.graph)
  const destination = documentLinks(after.destination.body, after.destination.path, after.graph)
  if (
    !same(
      [...keys(original, 0, section.start), ...keys(original, section.end)],
      [...keys(source, 0, section.start), ...keys(source, stubEnd)]
    ) ||
    !keys(source, section.start, stubEnd).includes(`id:${after.destination.metadata.id}`) ||
    (before.destination &&
      !same(
        keys(documentLinks(before.destination.body, before.destination.path, before.graph)),
        keys(destination, 0, appended)
      )) ||
    !same(
      moved.links.map((link) => link.key),
      keys(destination, appended)
    )
  ) {
    throw new Error(
      'Knowledge extraction would change link targets; use inline links or stable IDs and close code blocks before retrying. Nothing was saved.'
    )
  }
}
