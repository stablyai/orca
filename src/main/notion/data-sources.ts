import {
  isNotionObjectId,
  type NotionDataSourceSchema,
  type NotionDataSourceSchemaResult,
  type NotionListDataSourcesResult,
  type NotionStatusBucket
} from '../../shared/notion/notion-task-source'
import { notionErrorMessage } from './client'
import { readNotionToken } from './credential-store'
import { NotionApiError } from './notion-api-error'
import { collectNotionPages, notionRequest } from './notion-request'
import { resolveNotionSlot } from './organisation-connections'

type NotionDataSourceResult = { id?: unknown; title?: { plain_text?: unknown }[] }

type NotionOption = { id?: unknown; name?: unknown }

type NotionPropertySchema = {
  id?: unknown
  name?: unknown
  type?: unknown
  status?: { options?: NotionOption[]; groups?: { name?: unknown; option_ids?: unknown }[] }
  select?: { options?: NotionOption[] }
}

// Notion's three built-in status groups.
const GROUP_BUCKETS = new Map<unknown, NotionStatusBucket>([
  ['To-do', 'todo'],
  ['In progress', 'in_progress'],
  ['Complete', 'done']
])

export function parseNotionDataSourceSchema(
  properties: Record<string, NotionPropertySchema>
): NotionDataSourceSchema {
  const schema: NotionDataSourceSchema = {
    statusProperties: [],
    peopleProperties: [],
    selectProperties: []
  }
  for (const property of Object.values(properties)) {
    const { id, name, type } = property
    if (typeof id !== 'string' || typeof name !== 'string') {
      continue
    }
    if (type === 'people') {
      schema.peopleProperties.push({ id, name })
    }
    if (type === 'select') {
      schema.selectProperties.push({ id, name })
    }
    if (type !== 'status' && type !== 'select') {
      continue
    }
    const buckets = new Map<unknown, NotionStatusBucket>()
    for (const group of property.status?.groups ?? []) {
      const bucket = GROUP_BUCKETS.get(group.name)
      if (bucket && Array.isArray(group.option_ids)) {
        for (const optionId of group.option_ids) {
          buckets.set(optionId, bucket)
        }
      }
    }
    const options = (type === 'status' ? property.status : property.select)?.options ?? []
    schema.statusProperties.push({
      id,
      name,
      type,
      options: options.flatMap((option) =>
        typeof option.id === 'string' && typeof option.name === 'string'
          ? [{ id: option.id, name: option.name, suggestedBucket: buckets.get(option.id) ?? null }]
          : []
      )
    })
  }
  return schema
}

async function requireToken(organisationId: string | undefined): Promise<string> {
  const token = await readNotionToken(await resolveNotionSlot(organisationId))
  if (!token) {
    throw new NotionApiError('Notion is not connected.')
  }
  return token
}

function failure(error: unknown): { ok: false; error: string } {
  return { ok: false, error: notionErrorMessage(error, 'Could not load Notion databases.') }
}

/** Only databases shared with the integration are returned by Notion. */
export async function listDataSources(
  organisationId?: string
): Promise<NotionListDataSourcesResult> {
  try {
    const { results, truncated } = await collectNotionPages<NotionDataSourceResult>(
      await requireToken(organisationId),
      '/v1/search',
      { method: 'POST', body: { filter: { property: 'object', value: 'data_source' } } }
    )
    const dataSources = results.flatMap((result) => {
      if (typeof result.id !== 'string') {
        return []
      }
      const name = (result.title ?? [])
        .map((part) => (typeof part.plain_text === 'string' ? part.plain_text : ''))
        .join('')
        .trim()
      return [{ id: result.id, name: name || 'Untitled' }]
    })
    return { ok: true, dataSources, truncated }
  } catch (error) {
    return failure(error)
  }
}

export async function getDataSourceSchema(
  dataSourceId: string,
  organisationId?: string
): Promise<NotionDataSourceSchemaResult> {
  if (!isNotionObjectId(dataSourceId)) {
    return { ok: false, error: 'That is not a Notion database id.' }
  }
  try {
    const dataSource = await notionRequest<{
      properties?: Record<string, NotionPropertySchema>
    }>(await requireToken(organisationId), `/v1/data_sources/${dataSourceId}`)
    return { ok: true, schema: parseNotionDataSourceSchema(dataSource.properties ?? {}) }
  } catch (error) {
    return failure(error)
  }
}
