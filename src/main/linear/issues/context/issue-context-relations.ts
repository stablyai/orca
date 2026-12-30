import type {
  LinearCollectionMeta,
  LinearIssueRelation
} from '../../../../shared/linear/agent-result-types'
import { LINEAR_RELATIONS_CAP } from '../../../../shared/linear/agent-access'
import type { ResolvedIssue } from './issue-context-resolution'
import { getRequiredEntry, withLinearRead } from './issue-context-resolution'
import { linearConnectionHasNextPage, readConnectionPages } from './linear-connection-pages'
import {
  INVERSE_RELATIONS_QUERY,
  RELATIONS_QUERY,
  collectionMeta,
  type RawIssue,
  type RawIssueRelations,
  type RawRelationNode,
  type RawRelationsResponse
} from './issue-context-graphql'

const LISTED_RELATIONS_PER_DIRECTION = 8
// By Linear's docs, 25 issues with these links cost 3,000 to 6,000 points and 50 could cost 12,100; the query limit is 10,000.
export const LISTED_RELATIONS_ISSUE_PAGE_SIZE = 25

export const LISTED_RELATION_FIELDS = `
  relations(first: ${LISTED_RELATIONS_PER_DIRECTION}) {
    nodes { id type relatedIssue { id identifier title url } }
    pageInfo { hasNextPage }
  }
  inverseRelations(first: ${LISTED_RELATIONS_PER_DIRECTION}) {
    nodes { id type issue { id identifier title url } }
    pageInfo { hasNextPage }
  }
`

export function mapListedRelations(issue: RawIssueRelations): {
  relations: LinearIssueRelation[]
  relationsMeta: LinearCollectionMeta
} {
  const relations = [
    ...(issue.relations?.nodes ?? []).map((node) =>
      mapRelation(node, 'outbound', node.relatedIssue)
    ),
    ...(issue.inverseRelations?.nodes ?? []).map((node) => mapRelation(node, 'inbound', node.issue))
  ]
  const outboundHasMore = linearConnectionHasNextPage(issue.relations)
  const inboundHasMore = linearConnectionHasNextPage(issue.inverseRelations)
  return {
    relations,
    relationsMeta: collectionMeta(
      relations.length,
      LISTED_RELATIONS_PER_DIRECTION * 2,
      outboundHasMore || inboundHasMore
    )
  }
}

export async function readIssueRelations(
  resolved: ResolvedIssue
): Promise<{ items: LinearIssueRelation[]; meta: LinearCollectionMeta }> {
  const entry = await getRequiredEntry(resolved.workspace.id)
  const response = await readConnectionPages(LINEAR_RELATIONS_CAP, async (page) => {
    return await withLinearRead(entry, async () => {
      const raw = await entry.client.client.rawRequest<
        RawRelationsResponse,
        Record<string, unknown>
      >(RELATIONS_QUERY, { id: resolved.issue.id, ...page })
      return raw.data?.issue?.relations ?? null
    })
  })
  const outbound = response.nodes
    .slice(0, LINEAR_RELATIONS_CAP)
    .map((node) => mapRelation(node, 'outbound', node.relatedIssue))
  const remaining = LINEAR_RELATIONS_CAP - outbound.length
  // Probe inverse relations even at capacity so omitted inbound rows cannot look complete.
  const inverseReadLimit = Math.max(1, remaining)
  const inverse = await readConnectionPages(inverseReadLimit, async (page) => {
    return await withLinearRead(entry, async () => {
      const raw = await entry.client.client.rawRequest<
        RawRelationsResponse,
        Record<string, unknown>
      >(INVERSE_RELATIONS_QUERY, { id: resolved.issue.id, ...page })
      return raw.data?.issue?.inverseRelations ?? null
    })
  })
  const inbound = inverse.nodes
    .slice(0, remaining)
    .map((node) => mapRelation(node, 'inbound', node.issue))
  const items = [...outbound, ...inbound]
  const inverseOverflow = inverse.nodes.length > remaining
  return {
    items,
    meta: collectionMeta(
      items.length,
      LINEAR_RELATIONS_CAP,
      response.hasMore || inverse.hasMore || inverseOverflow
    )
  }
}

function mapRelation(
  node: RawRelationNode,
  direction: LinearIssueRelation['direction'],
  relatedIssue: RawIssue | null | undefined
): LinearIssueRelation {
  const type = node.type ?? null
  return {
    id: node.id,
    type,
    direction,
    relationship: relationPerspective(type, direction),
    relatedIssue: relatedIssue
      ? {
          id: relatedIssue.id,
          identifier: relatedIssue.identifier,
          title: relatedIssue.title,
          url: relatedIssue.url
        }
      : null
  }
}

function relationPerspective(
  type: string | null,
  direction: LinearIssueRelation['direction']
): LinearIssueRelation['relationship'] {
  if (type === 'blocks') {
    return direction === 'outbound' ? 'blocks' : 'blockedBy'
  }
  if (type === 'duplicate') {
    return direction === 'outbound' ? 'duplicateOf' : 'duplicatedBy'
  }
  if (type === 'similar') {
    return 'similar'
  }
  return 'relatedTo'
}
