import {
  isNotionObjectId,
  isNotionTaskSourceReadOnly,
  resolveNotionTaskSource,
  type NotionStatusProperty,
  type NotionTaskSource
} from '../../shared/notion/notion-task-source'
import {
  NOTION_COMMENT_MAX_LENGTH,
  NOTION_COMMENT_PART_LENGTH,
  NOTION_READ_ONLY_ERROR,
  type NotionAddTaskCommentArgs,
  type NotionAddTaskCommentResult,
  type NotionTaskStatusChoice,
  type NotionTaskStatusControl,
  type NotionUpdateTaskStatusArgs,
  type NotionUpdateTaskStatusResult
} from '../../shared/notion/notion-write-back'
import { notionErrorMessage } from './client'
import { readNotionToken } from './credential-store'
import { parseNotionDataSourceSchema } from './data-sources'
import { NotionApiError } from './notion-api-error'
import { notionRequest } from './notion-request'
import type { NotionSlot } from './notion-slot'
import { resolveNotionSlot } from './organisation-connections'
import { readNotionTaskMappings } from './task-mapping-store'

async function requireToken(slot: NotionSlot): Promise<string> {
  const token = await readNotionToken(slot)
  if (!token) {
    throw new NotionApiError('Notion is not connected.')
  }
  return token
}

async function readStatusProperty(
  token: string,
  source: NotionTaskSource
): Promise<NotionStatusProperty | null> {
  const dataSource = await notionRequest<{
    properties?: Parameters<typeof parseNotionDataSourceSchema>[0]
  }>(token, `/v1/data_sources/${source.dataSourceId}`)
  const { statusProperties } = parseNotionDataSourceSchema(dataSource.properties ?? {})
  return statusProperties.find((property) => property.id === source.statusPropertyId) ?? null
}

function toChoices(
  property: NotionStatusProperty,
  source: NotionTaskSource
): NotionTaskStatusChoice[] {
  return property.options.map(({ id, name }) => ({
    id,
    name,
    bucket: source.statusBuckets[id] ?? null
  }))
}

type PageStatusValue = { id?: unknown } | null

/** Null hides the status picker; the task itself still loads. */
export async function readStatusControl(
  token: string,
  page: {
    properties?: Record<
      string,
      { id?: unknown; status?: PageStatusValue; select?: PageStatusValue }
    >
  },
  source: NotionTaskSource
): Promise<NotionTaskStatusControl | null> {
  if (!source.statusPropertyId) {
    return null
  }
  const property = await readStatusProperty(token, source).catch(() => null)
  if (!property) {
    return null
  }
  const value = Object.values(page.properties ?? {}).find(
    (candidate) => candidate.id === source.statusPropertyId
  )
  const current = (value?.status ?? value?.select)?.id
  return {
    currentOptionId: typeof current === 'string' ? current : null,
    options: toChoices(property, source)
  }
}

// Notion answers 403 when the integration was created without the matching capability.
function writeErrorMessage(error: unknown, capability: string, fallback: string): string {
  return error instanceof NotionApiError && error.status === 403
    ? `Give the Notion integration the "${capability}" capability, then try again.`
    : notionErrorMessage(error, fallback)
}

export async function updateTaskStatus(
  args: NotionUpdateTaskStatusArgs
): Promise<NotionUpdateTaskStatusResult> {
  if (!isNotionObjectId(args.pageId)) {
    return { ok: false, error: 'That is not a Notion page id.' }
  }
  try {
    const slot = await resolveNotionSlot(args.organisationId)
    const token = await requireToken(slot)
    const source = resolveNotionTaskSource(await readNotionTaskMappings(slot), args.repoId)
    if (isNotionTaskSourceReadOnly(source)) {
      return { ok: false, error: NOTION_READ_ONLY_ERROR }
    }
    const property = source?.statusPropertyId ? await readStatusProperty(token, source) : null
    if (!source || !property) {
      return { ok: false, error: 'No status property is mapped. Choose one in Settings.' }
    }
    // Only an existing option: Notion would create an unknown select option.
    const status = toChoices(property, source).find((option) => option.id === args.optionId)
    if (!status) {
      return { ok: false, error: 'That status no longer exists. Reload the task.' }
    }
    await notionRequest(token, `/v1/pages/${args.pageId}`, {
      method: 'PATCH',
      body: { properties: { [property.id]: { [property.type]: { id: status.id } } } }
    })
    return { ok: true, status }
  } catch (error) {
    return {
      ok: false,
      error: writeErrorMessage(error, 'Update content', 'Could not update the Notion status.')
    }
  }
}

export function splitNotionCommentText(body: string): string[] {
  const parts: string[] = []
  let start = 0
  while (start < body.length) {
    let end = start + NOTION_COMMENT_PART_LENGTH
    // Keep a surrogate pair in one part.
    const last = body.charCodeAt(end - 1)
    if (end < body.length && last >= 0xd800 && last <= 0xdbff) {
      end -= 1
    }
    parts.push(body.slice(start, end))
    start = end
  }
  return parts
}

export async function addTaskComment(
  args: NotionAddTaskCommentArgs
): Promise<NotionAddTaskCommentResult> {
  if (!isNotionObjectId(args.pageId)) {
    return { ok: false, error: 'That is not a Notion page id.' }
  }
  const body = args.body.trim()
  if (!body) {
    return { ok: false, error: 'Write a comment first.' }
  }
  const parts = body.length <= NOTION_COMMENT_MAX_LENGTH ? splitNotionCommentText(body) : null
  if (!parts || parts.length > 100) {
    return { ok: false, error: 'That comment is too long for Notion.' }
  }
  try {
    const slot = await resolveNotionSlot(args.organisationId)
    const mappings = await readNotionTaskMappings(slot)
    if (isNotionTaskSourceReadOnly(resolveNotionTaskSource(mappings, args.repoId ?? null))) {
      return { ok: false, error: NOTION_READ_ONLY_ERROR }
    }
    await notionRequest(await requireToken(slot), '/v1/comments', {
      method: 'POST',
      body: {
        parent: { page_id: args.pageId },
        rich_text: parts.map((content) => ({ type: 'text', text: { content } }))
      }
    })
    return { ok: true }
  } catch (error) {
    return {
      ok: false,
      error: writeErrorMessage(error, 'Insert comments', 'Could not add the Notion comment.')
    }
  }
}
