import type { JiraMediaFormat } from '../../shared/jira/jira-attachment-image'
import type {
  JiraCreateField,
  JiraCreateFieldAllowedValue,
  JiraIssue,
  JiraIssueType,
  JiraPriority,
  JiraProject,
  JiraSite,
  JiraStatus,
  JiraUser
} from '../../shared/jira/jira-types'
import { buildJiraCreateTextAdf } from '../../shared/jira/jira-create-adf'
import { adfDateText } from './adf-text-marks'
import { adfToMarkdownText, type AdfToMarkdownOptions } from './adf-markdown'
import { isAdfInlineNode } from './adf-nodes'
import {
  asRecord,
  asString,
  asStringArray,
  asFiniteNumber,
  type JiraPagedResponse,
  type JiraRecord
} from './jira-record-pages'
import { jiraAvatarImageSource } from './attachments/avatar-image-source'
import { registerAttachmentImageGrant } from './attachments/image-grants'

export const ISSUE_FIELDS = [
  'summary',
  'description',
  'project',
  'issuetype',
  'status',
  'resolution',
  'assignee',
  'reporter',
  'priority',
  'labels',
  'created',
  'updated',
  'parent',
  'timeoriginalestimate',
  'timeestimate'
]

// Lists need metadata without expensive description parsing.
export const ISSUE_LIST_FIELDS = ISSUE_FIELDS.filter((field) => field !== 'description')

// Only detail reads need attachment metadata for inline media.
export const ISSUE_DETAIL_FIELDS = [...ISSUE_FIELDS, 'attachment']
// Omitted timestamps would make mapJiraIssue report lookup time as creation/update time.
export const ISSUE_SUMMARY_FIELDS = [
  'summary',
  'project',
  'issuetype',
  'status',
  'resolution',
  'created',
  'updated'
]
export function avatarUrl(value: unknown): string | undefined {
  const avatars = asRecord(value)
  return (
    asString(avatars['48x48']) ||
    asString(avatars['32x32']) ||
    asString(avatars['24x24']) ||
    undefined
  )
}

export function mapUser(value: unknown): JiraUser | undefined {
  const user = asRecord(value)
  // Server/DC users have no accountId; name (login) and key are its stable ids.
  const accountId = asString(user.accountId) || asString(user.name) || asString(user.key)
  if (!accountId) {
    return undefined
  }
  return {
    accountId,
    displayName: asString(user.displayName, 'Unknown'),
    email: typeof user.emailAddress === 'string' ? user.emailAddress : undefined,
    avatarUrl: avatarUrl(user.avatarUrls)
  }
}

export function mapUserWithAvatar(
  value: unknown,
  site: JiraSite,
  mediaFormat?: JiraMediaFormat
): JiraUser | undefined {
  const user = mapUser(value)
  if (mediaFormat !== 'reference' || !user?.avatarUrl) {
    return user
  }
  const raw = asRecord(value)
  const image = jiraAvatarImageSource(site, user.avatarUrl, asString(raw.key), asString(raw.name))
  return image ? { ...user, avatarImageUrl: registerAttachmentImageGrant(site, image) } : user
}

export function mapProject(value: unknown, site?: JiraSite): JiraProject {
  const project = asRecord(value)
  return {
    id: asString(project.id),
    key: asString(project.key),
    name: asString(project.name, asString(project.key)),
    siteId: site?.id,
    siteName: site?.displayName
  }
}

export function mapIssueType(value: unknown): JiraIssueType {
  const issueType = asRecord(value)
  return {
    id: asString(issueType.id),
    name: asString(issueType.name, 'Issue'),
    description: asString(issueType.description) || undefined,
    iconUrl: asString(issueType.iconUrl) || undefined,
    subtask: typeof issueType.subtask === 'boolean' ? issueType.subtask : undefined
  }
}

export function mapCreateFieldAllowedValue(value: unknown): JiraCreateFieldAllowedValue {
  const option = asRecord(value)
  return {
    id: asString(option.id) || undefined,
    value: asString(option.value) || undefined,
    name: asString(option.name) || undefined
  }
}

export function mapCreateField(value: unknown, fallbackKey = ''): JiraCreateField | null {
  const field = asRecord(value)
  const schema = asRecord(field.schema)
  const key =
    asString(field.key) ||
    asString(field.fieldId) ||
    asString(field.id) ||
    asString(field.fieldKey) ||
    fallbackKey
  if (!key) {
    return null
  }
  const allowedValues = Array.isArray(field.allowedValues)
    ? field.allowedValues.map(mapCreateFieldAllowedValue)
    : undefined
  return {
    key,
    name: asString(field.name, key),
    required: field.required === true,
    schema: {
      type: asString(schema.type) || undefined,
      items: asString(schema.items) || undefined,
      system: asString(schema.system) || undefined,
      custom: asString(schema.custom) || undefined
    },
    allowedValues
  }
}

export function getCreateFieldRecords(response: JiraPagedResponse<JiraRecord>): JiraRecord[] {
  if (Array.isArray(response.values)) {
    return response.values
  }
  if (Array.isArray(response.fields)) {
    return response.fields
  }
  if (response.fields && typeof response.fields === 'object') {
    return Object.entries(response.fields).map(([key, value]) => ({
      key,
      ...asRecord(value)
    }))
  }
  return []
}

export function mapPriority(value: unknown): JiraPriority | undefined {
  const priority = asRecord(value)
  const id = asString(priority.id)
  if (!id) {
    return undefined
  }
  return {
    id,
    name: asString(priority.name, 'Priority'),
    iconUrl: asString(priority.iconUrl) || undefined
  }
}

export function mapStatus(value: unknown, resolved = false): JiraStatus {
  const status = asRecord(value)
  const category = asRecord(status.statusCategory)
  const categoryKey = asString(category.key)
  // Older Jira Server omits statusCategory; a non-empty resolution marks those issues done.
  const inferredDone = !categoryKey && resolved
  return {
    id: asString(status.id),
    name: asString(status.name, 'Unknown'),
    categoryKey: categoryKey || (inferredDone ? 'done' : 'undefined'),
    categoryName: asString(category.name, inferredDone ? 'Done' : 'No Category'),
    colorName: asString(category.colorName) || undefined
  }
}

export function issueUrl(site: JiraSite, key: string): string {
  return `${site.siteUrl}/browse/${encodeURIComponent(key)}`
}

// REST v2 (Server/DC) bodies are plain text; v3 (Cloud) requires ADF documents.
export async function toBodyText(site: JiraSite, text: string): Promise<unknown> {
  if (site.authType === 'server') {
    return text
  }
  const { markdownToAdf } = await import('./markdown-adf')
  return markdownToAdf(text)
}

/** Callers do not know the site type, so paragraph fields get the format its REST version accepts here. */
export function toCustomFieldValue(site: JiraSite, fieldKey: string, value: unknown): unknown {
  if (fieldKey === 'environment' && typeof value === 'string') {
    // The dialog's Environment is plain text, so Markdown marks in it stay literal.
    return site.authType === 'server' ? value : buildJiraCreateTextAdf(value)
  }
  if (site.authType === 'server' && asRecord(value).type === 'doc') {
    return adfPlainText(value)
  }
  return value
}

function adfPlainText(node: unknown): string {
  const { type, text, content, attrs } = asRecord(node)
  if (type === 'hardBreak') {
    return '\n'
  }
  if (!Array.isArray(content)) {
    // Dates, mentions, emoji and inline cards keep their text in attrs, as adf-text-marks.ts reads them.
    const dateText = adfDateText(node)
    if (dateText !== null) {
      return dateText
    }
    const { text: label, shortName, url } = asRecord(attrs)
    return asString(text) || asString(label) || asString(shortName) || asString(url)
  }
  return content.map(adfPlainText).join(content.every(isAdfInlineNode) ? '' : '\n')
}

/** Site-specific custom field ids for agile data; discovered per site, see jira-agile-fields.ts. */
export type JiraAgileFieldIds = {
  sprint?: string
  storyPoints?: string[]
}

function mapParent(value: unknown): JiraIssue['parent'] {
  const parent = asRecord(value)
  const key = asString(parent.key)
  if (!key) {
    return undefined
  }
  const fields = asRecord(parent.fields)
  return {
    key,
    title: asString(fields.summary, key),
    issueTypeName: asString(asRecord(fields.issuetype).name) || undefined
  }
}

// Cloud returns sprint objects; Server/DC returns "…Sprint@…[id=1,…,name=Sprint 3,…]" strings.
function sprintName(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return /name=(.*?)(?:,(?:startDate|endDate|completeDate|sequence|goal)=|\]$)/.exec(value)?.[1]
  }
  return asString(asRecord(value).name) || undefined
}

function sprintState(value: unknown): string | undefined {
  if (typeof value === 'string') {
    return /state=([^,\]]+)/.exec(value)?.[1]
  }
  return asString(asRecord(value).state) || undefined
}

// Sprints are ordered by ID; the last entry may be closed.
export function mapSprint(value: unknown): string | undefined {
  const sprints = Array.isArray(value) ? value : value ? [value] : []
  const active = sprints.find((sprint) => sprintState(sprint)?.toLowerCase() === 'active')
  return sprintName(active ?? sprints.at(-1))
}

export function mapJiraIssue(
  site: JiraSite,
  raw: JiraRecord,
  adfOptions?: AdfToMarkdownOptions,
  agileFields: JiraAgileFieldIds = {},
  mediaFormat?: JiraMediaFormat
): JiraIssue {
  const fields = asRecord(raw.fields)
  const key = asString(raw.key)
  const resolution = asRecord(fields.resolution)
  return {
    id: asString(raw.id, key),
    key,
    siteId: site.id,
    siteName: site.displayName,
    title: asString(fields.summary, key || 'Untitled issue'),
    description: adfToMarkdownText(fields.description, adfOptions),
    url: issueUrl(site, key),
    project: mapProject(fields.project, site),
    issueType: mapIssueType(fields.issuetype),
    status: mapStatus(fields.status, Boolean(asString(resolution.id) || asString(resolution.name))),
    labels: asStringArray(fields.labels),
    assignee: mapUserWithAvatar(fields.assignee, site, mediaFormat),
    reporter: mapUser(fields.reporter),
    priority: mapPriority(fields.priority),
    parent: mapParent(fields.parent),
    sprint: agileFields.sprint ? mapSprint(fields[agileFields.sprint]) : undefined,
    storyPoints:
      agileFields.storyPoints
        ?.map((id) => asFiniteNumber(fields[id]))
        .find((value) => value !== null) ?? undefined,
    originalEstimateSeconds: asFiniteNumber(fields.timeoriginalestimate) ?? undefined,
    remainingEstimateSeconds: asFiniteNumber(fields.timeestimate) ?? undefined,
    createdAt: asString(fields.created, new Date().toISOString()),
    updatedAt: asString(fields.updated, new Date().toISOString())
  }
}
