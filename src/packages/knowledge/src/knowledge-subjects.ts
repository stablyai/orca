import type { KnowledgeRememberInput } from '../../../shared/knowledge/knowledge-remember'
import type { KnowledgeRecord } from '../../../shared/knowledge/knowledge-record'
import type { KnowledgeCatalog } from './knowledge-catalog'

export function normalizedKnowledgeSubject(text: string): string {
  return text.normalize('NFKC').toLowerCase().trim().replace(/\s+/g, ' ')
}

export function exactKnowledgeSubjects(
  pages: readonly KnowledgeRecord[],
  name: string
): KnowledgeRecord[] {
  return pages.filter(
    (page) =>
      page.metadata.id === name ||
      [page.metadata.title, ...(page.metadata.aliases ?? [])].some(
        (alias) => normalizedKnowledgeSubject(alias) === normalizedKnowledgeSubject(name)
      )
  )
}

export function knowledgeRememberSubjects(
  pages: readonly KnowledgeRecord[],
  item: Pick<
    KnowledgeRememberInput['items'][number],
    'text' | 'subject' | 'infer_subject' | 'about'
  >
): KnowledgeRecord[] {
  if (item.subject) {
    return exactKnowledgeSubjects(pages, item.subject)
  }
  if (!item.infer_subject) {
    return []
  }
  const uniqueHints = knowledgeHintedSubjects(pages, item.about)
  if (uniqueHints.length) {
    return uniqueHints
  }
  const text = ` ${normalizedKnowledgeSubject(item.text)} `
  const mentioned = (phrase: string) =>
    new RegExp(
      `(?:^|[^\\p{L}\\p{N}_])${normalizedKnowledgeSubject(phrase).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:$|[^\\p{L}\\p{N}_])`,
      'u'
    ).test(text)
  const matched = pages.filter((page) =>
    [page.metadata.id, page.metadata.title, ...(page.metadata.aliases ?? [])].some(
      (name) =>
        !(page.metadata.type === 'person' && !normalizedKnowledgeSubject(name).includes(' ')) &&
        mentioned(name)
    )
  )
  if (matched.length !== 1) {
    return matched
  }
  const competitors = pages.filter(
    (page) =>
      page !== matched[0] &&
      ['person', 'company', 'project'].includes(page.metadata.type ?? '') &&
      [page.metadata.title, ...(page.metadata.aliases ?? [])].some((name) =>
        mentioned(normalizedKnowledgeSubject(name).split(' ')[0]!)
      )
  )
  return [...matched, ...competitors]
}

export function knowledgeEntityPages(catalog: KnowledgeCatalog): KnowledgeRecord[] {
  if (!catalog.ontology) {
    return []
  }
  const entityTypes = new Set(
    catalog.ontology.definitions
      .filter(
        (definition) =>
          definition.kind === 'page' &&
          (definition.primitive === 'entity' ||
            ['concept', 'project', 'deal'].includes(definition.name))
      )
      .map((definition) => definition.name)
  )
  return catalog.current.filter(
    (record) =>
      record.metadata.kind === 'page' && entityTypes.has(catalog.types.get(record.path) ?? '')
  )
}

export function knowledgeHintedSubjects(
  pages: readonly KnowledgeRecord[],
  hint: string | undefined
): KnowledgeRecord[] {
  const hinted = hint
    ? [hint, ...hint.split(/[,;]/)].flatMap((name) => exactKnowledgeSubjects(pages, name))
    : []
  return [...new Map(hinted.map((page) => [page.metadata.id, page])).values()]
}
