import {
  notionBlocksToMarkdown,
  type NotionBlock
} from '../../shared/notion/notion-blocks-to-markdown'
import {
  isNotionObjectId,
  resolveNotionTaskSource,
  type NotionTaskSource
} from '../../shared/notion/notion-task-source'
import type {
  NotionGetTaskArgs,
  NotionGetTaskResult,
  NotionListTasksArgs,
  NotionListTasksResult,
  NotionTask
} from '../../shared/notion/notion-tasks'
import { notionErrorMessage } from './client'
import { readNotionToken } from './credential-store'
import { NotionApiError } from './notion-api-error'
import { notionRequest } from './notion-request'
import { notionPageTitle, readRelationNames, relatedPageIds } from './relation-assignees'
import { resolveNotionSlot } from './organisation-connections'
import { readNotionTaskMappings } from './task-mapping-store'
import { readStatusControl } from './write-back'

export const NOTION_TASK_PAGE_SIZE = 50
// Bounds the requests one page detail can spend against Notion's rate limit.
const MAX_BLOCK_REQUESTS = 40
const MAX_BLOCK_DEPTH = 8

type NotionText = { plain_text?: unknown }

type NotionPageProperty = {
  id?: unknown
  type?: unknown
  title?: NotionText[]
  status?: { id?: unknown; name?: unknown } | null
  select?: { id?: unknown; name?: unknown } | null
  people?: { name?: unknown }[]
  relation?: { id?: unknown }[]
}

export type NotionPage = {
  id?: unknown
  url?: unknown
  last_edited_time?: unknown
  properties?: Record<string, NotionPageProperty>
}

type NotionPagedResponse<T> = {
  results?: T[]
  has_more?: boolean
  next_cursor?: string | null
}

type NotionBlockResult = NotionBlock & { id?: unknown; has_children?: unknown }

function text(value: unknown): string | null {
  return typeof value === 'string' && value ? value : null
}

function toTask(
  page: NotionPage,
  source: NotionTaskSource,
  organisationId: string | undefined,
  relationNames: ReadonlyMap<string, string>
): NotionTask | null {
  if (typeof page.id !== 'string') {
    return null
  }
  const properties = Object.values(page.properties ?? {})
  const byId = (id: string | null): NotionPageProperty | undefined =>
    id ? properties.find((property) => property.id === id) : undefined
  const title = notionPageTitle(page)
  const statusProperty = byId(source.statusPropertyId)
  const status = statusProperty?.status ?? statusProperty?.select ?? null
  const statusId = text(status?.id)
  const priority = byId(source.priorityPropertyId)
  return {
    ...(organisationId ? { organisationId } : {}),
    id: page.id,
    title: title || 'Untitled',
    url: text(page.url) ?? '',
    status: text(status?.name),
    bucket: (statusId && source.statusBuckets[statusId]) || null,
    assignees: [
      ...new Set([
        ...(byId(source.assigneePropertyId)?.people ?? []).flatMap(
          (person) => text(person.name) ?? []
        ),
        ...relatedPageIds(page, source).flatMap((id) => relationNames.get(id) ?? [])
      ])
    ],
    priority: text(priority?.select?.name ?? priority?.status?.name),
    lastEditedTime: text(page.last_edited_time)
  }
}

async function resolveAccess({
  repoId,
  organisationId
}: Pick<NotionListTasksArgs, 'repoId' | 'organisationId'>): Promise<{
  token: string
  source: NotionTaskSource | null
}> {
  const slot = await resolveNotionSlot(organisationId)
  const token = await readNotionToken(slot)
  if (!token) {
    throw new NotionApiError('Notion is not connected.')
  }
  return { token, source: resolveNotionTaskSource(await readNotionTaskMappings(slot), repoId) }
}

const UNMAPPED = 'No Notion database is mapped. Choose one in Settings.'

function filtersByAssignee(source: NotionTaskSource): boolean {
  return Boolean(
    (source.assigneePropertyId && source.assigneeUserIds?.length) ||
    source.assigneeRelation?.pageIds.length
  )
}

/** Title search and the mapping's assignee filters, combined when both apply. */
export function notionTaskFilter(
  source: NotionTaskSource,
  query: string | undefined
): { filter?: Record<string, unknown> } {
  const parts: Record<string, unknown>[] = []
  if (query) {
    // 'title' is the fixed id of every database's title property.
    parts.push({ property: 'title', title: { contains: query } })
  }
  const userIds = source.assigneePropertyId ? (source.assigneeUserIds ?? []) : []
  const relation = source.assigneeRelation
  const byAssignee: Record<string, unknown>[] = [
    ...userIds.map((id) => ({ property: source.assigneePropertyId, people: { contains: id } })),
    ...(relation?.pageIds ?? []).map((id) => ({
      property: relation?.property,
      relation: { contains: id }
    }))
  ]
  if (byAssignee.length > 0) {
    parts.push(byAssignee.length === 1 ? byAssignee[0] : { or: byAssignee })
  }
  if (parts.length === 0) {
    return {}
  }
  return { filter: parts.length === 1 ? parts[0] : { and: parts } }
}

export async function listTasks(args: NotionListTasksArgs): Promise<NotionListTasksResult> {
  try {
    const { token, source } = await resolveAccess(args)
    if (!source) {
      return { ok: false, error: UNMAPPED, unmapped: true }
    }
    const query = args.query?.trim()
    const response = await notionRequest<NotionPagedResponse<NotionPage>>(
      token,
      `/v1/data_sources/${source.dataSourceId}/query`,
      {
        method: 'POST',
        body: {
          page_size: NOTION_TASK_PAGE_SIZE,
          sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }],
          // 'title' is the fixed id of every database's title property.
          ...notionTaskFilter(source, query),
          ...(args.cursor ? { start_cursor: args.cursor } : {})
        }
      }
    )
    const pages = response.results ?? []
    const names = await readRelationNames(token, pages, source)
    // Notion filtered by the chosen assignees, so every task it returned is theirs, named or not.
    const mine = filtersByAssignee(source) ? { mine: true } : {}
    return {
      ok: true,
      dataSourceName: source.dataSourceName,
      tasks: pages.flatMap((page) => {
        const task = toTask(page, source, args.organisationId, names)
        return task ? { ...task, ...mine } : []
      }),
      nextCursor: response.has_more ? (response.next_cursor ?? null) : null,
      ...(args.organisationId ? { organisationId: args.organisationId } : {})
    }
  } catch (error) {
    return { ok: false, error: notionErrorMessage(error, 'Could not load Notion tasks.') }
  }
}

async function readBlocks(
  token: string,
  blockId: string,
  depth: number,
  budget: { requests: number; truncated: boolean }
): Promise<NotionBlock[]> {
  const blocks: NotionBlock[] = []
  let cursor: string | null = null
  do {
    if (budget.requests >= MAX_BLOCK_REQUESTS) {
      budget.truncated = true
      return blocks
    }
    budget.requests += 1
    const query = new URLSearchParams({ page_size: '100' })
    if (cursor) {
      query.set('start_cursor', cursor)
    }
    const response: NotionPagedResponse<NotionBlockResult> = await notionRequest(
      token,
      `/v1/blocks/${blockId}/children?${query}`
    )
    for (const block of response.results ?? []) {
      // Child pages and databases are separate documents, not part of this body.
      const childId =
        block.has_children === true &&
        block.type !== 'child_page' &&
        block.type !== 'child_database' &&
        typeof block.id === 'string' &&
        isNotionObjectId(block.id)
          ? block.id
          : null
      const nested = childId !== null
      if (nested && depth >= MAX_BLOCK_DEPTH) {
        budget.truncated = true
      }
      blocks.push(
        childId !== null && depth < MAX_BLOCK_DEPTH
          ? { ...block, children: await readBlocks(token, childId, depth + 1, budget) }
          : block
      )
    }
    cursor = response.has_more ? (response.next_cursor ?? null) : null
  } while (cursor)
  return blocks
}

export async function getTask(args: NotionGetTaskArgs): Promise<NotionGetTaskResult> {
  if (!isNotionObjectId(args.pageId)) {
    return { ok: false, error: 'That is not a Notion page id.' }
  }
  try {
    const { token, source } = await resolveAccess(args)
    if (!source) {
      return { ok: false, error: UNMAPPED }
    }
    const page = await notionRequest<NotionPage>(token, `/v1/pages/${args.pageId}`)
    const names = await readRelationNames(token, [page], source)
    const task = toTask(page, source, args.organisationId, names)
    if (!task) {
      return { ok: false, error: 'Could not load this Notion task.' }
    }
    const budget = { requests: 0, truncated: false }
    const blocks = await readBlocks(token, args.pageId, 0, budget)
    return {
      ok: true,
      task,
      markdown: notionBlocksToMarkdown(blocks),
      statusControl: source.readOnly ? null : await readStatusControl(token, page, source),
      ...(source.readOnly ? { readOnly: true } : {}),
      truncated: budget.truncated,
      ...(args.organisationId ? { organisationId: args.organisationId } : {})
    }
  } catch (error) {
    return { ok: false, error: notionErrorMessage(error, 'Could not load this Notion task.') }
  }
}
