import { LINEAR_CLOSED_STATE_TYPES, type LinearIssue } from '#shared/linear/issue-types'

// Limit nested connections on 50-issue pages and surface truncation instead of claiming an exact count.
export const LINEAR_BLOCKING_RELATIONS = `
  inverseRelations(first: 8) {
    nodes { type other: issue { identifier state { type } } }
    pageInfo { hasNextPage }
  }
  relations(first: 8) {
    nodes { type other: relatedIssue { identifier state { type } } }
    pageInfo { hasNextPage }
  }
`

type RelationPage = {
  nodes: { type: string; other?: { identifier: string; state?: { type: string } | null } | null }[]
  pageInfo: { hasNextPage: boolean }
}

export type LinearRelationFields = {
  inverseRelations?: RelationPage | null
  relations?: RelationPage | null
}

export function linearBlockingRelations(
  fields: LinearRelationFields
): LinearIssue['blockingRelations'] {
  let partial = false
  const open = (page: RelationPage | null | undefined) => {
    if (page?.pageInfo.hasNextPage) {
      partial = true
    }
    const keys = new Set<string>()
    for (const { type, other } of page?.nodes ?? []) {
      if (type !== 'blocks') {
        continue
      }
      if (!other?.state?.type) {
        partial = true
      } else if (!LINEAR_CLOSED_STATE_TYPES.includes(other.state.type)) {
        keys.add(other.identifier)
      }
    }
    return [...keys]
  }
  const blockedBy = open(fields.inverseRelations)
  const blocks = open(fields.relations)
  return partial || blockedBy.length || blocks.length ? { blockedBy, blocks, partial } : undefined
}
