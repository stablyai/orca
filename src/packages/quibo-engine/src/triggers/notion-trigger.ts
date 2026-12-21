import type { OrgAutomationEngine, OrgTriggerEvent } from '../orca-adapter/org-automations'
import type { OrcaCaller } from '../orca-adapter/types'

export const DEFAULT_LH_NOTION_DATABASE_ID = '2efbd3bd-193b-80e9-9e79-e978fb4b28d4'
export const DEFAULT_NOTION_API_VERSION = '2022-06-28'
export const DEFAULT_NOTION_POLL_INTERVAL_MS = 30_000

export type NotionPageSnapshot = {
  readonly pageId: string
  readonly title: string
  readonly status: string | null
  readonly labels: readonly string[]
  readonly lastEditedTime: string
  readonly url?: string
}

export type NotionTriggerConfig = {
  readonly orgId: string
  readonly databaseId: string
  readonly tokenEnvVar?: string
  readonly token?: string
  readonly apiBaseUrl?: string
  readonly notionVersion?: string
  readonly statusProperty?: string
  readonly labelsProperty?: string
  readonly pollIntervalMs?: number
  readonly pageSize?: number
  readonly fetchImpl?: typeof fetch
}

export type NotionPollSummary = {
  readonly enabled: boolean
  readonly disabledReason?: string
  readonly polledPages: number
  readonly emittedEvents: readonly OrgTriggerEvent[]
}

function extractPlainText(prop: Record<string, unknown> | undefined): string {
  if (!prop) {
    return ''
  }
  const arr = Array.isArray(prop.title)
    ? prop.title
    : Array.isArray(prop.rich_text)
      ? prop.rich_text
      : []
  return arr
    .map((item) => {
      if (typeof item === 'object' && item !== null && 'plain_text' in item) {
        return String((item as { plain_text: unknown }).plain_text ?? '')
      }
      return ''
    })
    .join('')
    .trim()
}

function extractStatus(prop: Record<string, unknown> | undefined): string | null {
  if (!prop) {
    return null
  }
  const statusObj = prop.status as { name?: unknown } | null | undefined
  if (statusObj && typeof statusObj.name === 'string') {
    return statusObj.name
  }
  const selectObj = prop.select as { name?: unknown } | null | undefined
  if (selectObj && typeof selectObj.name === 'string') {
    return selectObj.name
  }
  return null
}

function extractLabels(prop: Record<string, unknown> | undefined): string[] {
  if (!prop || !Array.isArray(prop.multi_select)) {
    return []
  }
  const labels: string[] = []
  for (const item of prop.multi_select) {
    if (typeof item === 'object' && item !== null && 'name' in item) {
      const name = (item as { name?: unknown }).name
      if (typeof name === 'string' && name.trim()) {
        labels.push(name.trim())
      }
    }
  }
  return labels
}

export function parseNotionPageSnapshot(
  raw: Record<string, unknown>,
  statusProperty = 'Status',
  labelsProperty = 'Labels'
): NotionPageSnapshot | null {
  const pageId = typeof raw.id === 'string' ? raw.id : null
  const lastEditedTime =
    typeof raw.last_edited_time === 'string' ? raw.last_edited_time : null
  if (!pageId || !lastEditedTime) {
    return null
  }

  const properties =
    typeof raw.properties === 'object' && raw.properties !== null
      ? (raw.properties as Record<string, Record<string, unknown>>)
      : {}

  let title = ''
  for (const prop of Object.values(properties)) {
    if (prop && prop.type === 'title') {
      title = extractPlainText(prop)
      break
    }
  }
  if (!title) {
    title = pageId
  }

  const status = extractStatus(properties[statusProperty])
  const labels = extractLabels(properties[labelsProperty])
  const url = typeof raw.url === 'string' ? raw.url : undefined

  return {
    pageId,
    title,
    status,
    labels,
    lastEditedTime,
    url
  }
}

/**
 * Strictly read-only Notion database poller for quibo-engine.
 * Queries POST /v1/databases/{databaseId}/query only; never creates or modifies Notion pages.
 * Safely stays disabled if the token (default NOTION_LH_TOKEN) is absent.
 */
export class ReadOnlyNotionTrigger {
  private readonly config: NotionTriggerConfig
  private readonly seenRevisions = new Map<string, string>()

  constructor(config: NotionTriggerConfig) {
    this.config = config
  }

  resolveToken(env: NodeJS.ProcessEnv = process.env): string | null {
    const direct = this.config.token?.trim()
    if (direct) {
      return direct
    }
    const envVar = this.config.tokenEnvVar ?? 'NOTION_LH_TOKEN'
    const fromEnv = env[envVar]?.trim()
    return fromEnv ? fromEnv : null
  }

  async pollOnce(options?: {
    readonly env?: NodeJS.ProcessEnv
    readonly automationEngine?: OrgAutomationEngine
    readonly caller?: OrcaCaller
  }): Promise<NotionPollSummary> {
    const token = this.resolveToken(options?.env)
    if (!token) {
      return {
        enabled: false,
        disabledReason: `Missing Notion token (${this.config.tokenEnvVar ?? 'NOTION_LH_TOKEN'})`,
        polledPages: 0,
        emittedEvents: []
      }
    }

    const fetchFn = this.config.fetchImpl ?? globalThis.fetch
    const apiBase = (this.config.apiBaseUrl ?? 'https://api.notion.com').replace(/\/+$/, '')
    const url = `${apiBase}/v1/databases/${encodeURIComponent(this.config.databaseId)}/query`

    const response = await fetchFn(url, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Notion-Version': this.config.notionVersion ?? DEFAULT_NOTION_API_VERSION,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        page_size: this.config.pageSize ?? 25,
        sorts: [{ timestamp: 'last_edited_time', direction: 'descending' }]
      })
    })

    if (!response.ok) {
      throw new Error(`Notion read-only query failed with HTTP ${response.status}`)
    }

    const body = (await response.json()) as { results?: unknown }
    const results = Array.isArray(body.results) ? body.results : []
    const statusProp = this.config.statusProperty ?? 'Status'
    const labelsProp = this.config.labelsProperty ?? 'Labels'

    const emittedEvents: OrgTriggerEvent[] = []
    let polledPages = 0

    for (const raw of results) {
      if (typeof raw !== 'object' || raw === null) {
        continue
      }
      const snapshot = parseNotionPageSnapshot(
        raw as Record<string, unknown>,
        statusProp,
        labelsProp
      )
      if (!snapshot) {
        continue
      }
      polledPages += 1

      const prevRevision = this.seenRevisions.get(snapshot.pageId)
      if (prevRevision === snapshot.lastEditedTime) {
        continue
      }
      this.seenRevisions.set(snapshot.pageId, snapshot.lastEditedTime)

      const event: OrgTriggerEvent = {
        orgId: this.config.orgId,
        source: 'notion',
        eventType: 'task.updated',
        dedupeKey: `${snapshot.pageId}:${snapshot.lastEditedTime}`,
        status: snapshot.status ?? undefined,
        labels: snapshot.labels,
        summary: snapshot.title,
        payload: {
          databaseId: this.config.databaseId,
          pageId: snapshot.pageId,
          lastEditedTime: snapshot.lastEditedTime,
          url: snapshot.url
        }
      }
      emittedEvents.push(event)

      if (options?.automationEngine && options.caller) {
        await options.automationEngine.dispatch(options.caller, event)
      }
    }

    return {
      enabled: true,
      polledPages,
      emittedEvents
    }
  }
}

export function createLhReadOnlyNotionTrigger(
  overrides?: Partial<NotionTriggerConfig>
): ReadOnlyNotionTrigger {
  return new ReadOnlyNotionTrigger({
    orgId: 'learning-heroes',
    databaseId: DEFAULT_LH_NOTION_DATABASE_ID,
    tokenEnvVar: 'NOTION_LH_TOKEN',
    pollIntervalMs: DEFAULT_NOTION_POLL_INTERVAL_MS,
    ...overrides
  })
}
