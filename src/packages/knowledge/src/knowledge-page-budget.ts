import type { KnowledgePageBudget } from '../../../shared/knowledge/knowledge-page-budget'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'
import {
  knowledgeAuthoredHrefs,
  knowledgeLinkGraph,
  type KnowledgeLinkGraph
} from './knowledge-markdown-links'
import { effectiveKnowledgeRecord, knowledgeRecordRedirects } from './knowledge-record-redirects'

export type KnowledgeSection = { heading: string; level: number; start: number; end: number }

export function knowledgePageSections(body: string): KnowledgeSection[] {
  const headings: Omit<KnowledgeSection, 'end'>[] = []
  let fence = ''
  let start = 0
  for (const raw of body.split('\n')) {
    const line = raw.replace(/\r$/, '')
    const marker = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (fence) {
      if (
        marker &&
        marker[0] === fence[0] &&
        marker.length >= fence.length &&
        !line.trim().slice(marker.length).trim()
      ) {
        fence = ''
      }
    } else if (marker) {
      fence = marker
    } else {
      const heading = /^ {0,3}(#{1,6})(?=[ \t]|$)[ \t]*(.*?)(?:[ \t]+#+)?[ \t]*$/.exec(line)
      if (heading) {
        headings.push({ heading: heading[2]!, level: heading[1]!.length, start })
      }
    }
    start += raw.length + 1
  }
  return headings.map((heading, index) => ({
    ...heading,
    end: headings.slice(index + 1).find((next) => next.level <= heading.level)?.start ?? body.length
  }))
}

function hubStatus(
  graph: KnowledgeLinkGraph,
  id: string,
  hubPercentile: number
): KnowledgePageBudget['pages'][number]['hub'] {
  const degree = graph.neighbours.get(id)?.size ?? 0
  const below = [...graph.neighbours.values()].filter(
    (neighbours) => neighbours.size < degree
  ).length
  const percentile = graph.pages.size ? (below * 100) / graph.pages.size : 0
  return {
    hub: graph.pages.size >= 20 && degree >= 10 && percentile >= hubPercentile,
    degree,
    percentile: Math.floor(percentile * 10) / 10,
    hubPercentile,
    pages: graph.pages.size,
    minPages: 20,
    minDegree: 10
  }
}

function mentions(body: string, record: KnowledgeRecord): number {
  let total = 0
  for (const name of new Set(
    [record.metadata.title, ...(record.metadata.aliases ?? [])]
      .map((name) => name.trim())
      .filter((name) => name.length >= 3)
  )) {
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    total +=
      body.match(new RegExp(`(?<![\\p{L}\\p{N}])${escaped}(?![\\p{L}\\p{N}])`, 'giu'))?.length ?? 0
  }
  return Math.min(999, total)
}

export function knowledgePageBudget(
  changes: { before?: KnowledgeRecord; after: KnowledgeRecord }[],
  catalog: KnowledgeCatalog,
  guards: ReadonlyMap<string, 'withdrawn' | 'superseded'>,
  hubPercentile = 90
): KnowledgePageBudget | null {
  const growing = changes.filter(
    ({ before, after }) =>
      after.metadata.kind === 'page' &&
      after.body.length > 12000 &&
      after.body.length > (before?.body.length ?? 0)
  )
  if (!growing.length) {
    return null
  }
  const graph = knowledgeLinkGraph(catalog, guards)
  const redirects = knowledgeRecordRedirects(catalog, guards)
  const relationships = catalog.current
    .filter((record) => record.metadata.kind === 'relationship')
    .map((record) => effectiveKnowledgeRecord(record, redirects))
  const pages = growing.flatMap(({ before, after }) => {
    const hub = hubStatus(graph, after.metadata.id, hubPercentile)
    const budgetChars = hub.hub ? 12000 : 24000
    if (after.body.length <= budgetChars) {
      return []
    }
    const body = before?.body ?? after.body
    const sections = knowledgePageSections(body)
    const neighbours = new Set(graph.neighbours.get(after.metadata.id))
    for (const relationship of relationships) {
      if (relationship.metadata.from === after.metadata.id && relationship.metadata.to) {
        neighbours.add(relationship.metadata.to)
      }
      if (relationship.metadata.to === after.metadata.id && relationship.metadata.from) {
        neighbours.add(relationship.metadata.from)
      }
    }
    neighbours.delete(after.metadata.id)
    return [
      {
        id: before?.metadata.id ?? null,
        title: after.metadata.title.slice(0, 200),
        currentChars: before?.body.length ?? 0,
        attemptedChars: after.body.length,
        budgetChars,
        hub,
        sectionsOf: before ? ('current' as const) : ('attempted' as const),
        sections: [...sections]
          .sort((a, b) => b.end - b.start - (a.end - a.start) || a.start - b.start)
          .slice(0, 6)
          .map((section) => {
            const content = body.slice(section.start, section.end)
            const targets = new Set(
              knowledgeAuthoredHrefs(content).flatMap(
                (href) => graph.resolve(href, after.path)?.id ?? []
              )
            )
            const candidates = [...neighbours]
              .flatMap((id) => graph.pages.get(id) ?? [])
              .map((candidate) => ({
                candidate,
                linked: targets.has(candidate.metadata.id),
                mentions: mentions(content, candidate)
              }))
              .filter((candidate) => candidate.linked || candidate.mentions)
              .sort(
                (a, b) =>
                  Number(b.linked) - Number(a.linked) ||
                  b.mentions - a.mentions ||
                  a.candidate.metadata.id.localeCompare(b.candidate.metadata.id)
              )
              .slice(0, 3)
              .map(({ candidate, linked, mentions }) => ({
                id: candidate.metadata.id,
                title: candidate.metadata.title.slice(0, 200),
                type: (catalog.types.get(candidate.path) ?? '').slice(0, 100),
                linked,
                mentions,
                headroomChars:
                  (hubStatus(graph, candidate.metadata.id, hubPercentile).hub ? 12000 : 24000) -
                  candidate.body.length
              }))
            return {
              ...section,
              heading: section.heading.slice(0, 200),
              chars: section.end - section.start,
              subsections: sections.filter(
                (child) =>
                  child.start > section.start &&
                  child.end <= section.end &&
                  child.level > section.level
              ).length,
              candidates
            }
          })
      }
    ]
  })
  return pages.length ? { pages } : null
}
