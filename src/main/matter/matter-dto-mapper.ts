/**
 * Local patch (item 188): Matter IssueDto/ProjectDto -> Orca task-source shapes.
 * Only the read direction exists in stage 1 (S1).
 */
import { isPlainRecord } from '#shared/validation/plain-record'
import {
  isMatterStatusClosed,
  type MatterIssue,
  type MatterIssueActivityItem,
  type MatterProject
} from '#shared/matter/matter-types'
import { buildMatterIssueUrl } from '#shared/matter/matter-issue-url'

function strings(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((item): item is string => typeof item === 'string')
    : []
}

function optionalString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined
}

function optionalNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function optionalField(record: Record<string, unknown>, key: string): Record<string, string> {
  const value = optionalString(record[key])
  return value === undefined ? {} : { [key]: value }
}

function recordOf(value: unknown): Record<string, unknown> {
  return isPlainRecord(value) ? value : {}
}

export function mapMatterIssue(
  input: unknown,
  args: { baseUrl: string; memberNames?: ReadonlyMap<string, string>; workspaceId?: string }
): MatterIssue {
  const raw = recordOf(input)
  const id = typeof raw.id === 'string' ? raw.id : ''
  const status = typeof raw.status === 'string' ? raw.status : ''
  const assignees = strings(raw.assignees)
  const assigneeNames = args.memberNames
    ? assignees.flatMap((id) => {
        const name = args.memberNames?.get(id)
        return name ? [name] : []
      })
    : []
  return {
    id,
    workspaceId: optionalString(raw.workspaceId) ?? args.workspaceId ?? '',
    ...optionalField(raw, 'projectId'),
    ...optionalField(raw, 'teamId'),
    ...optionalField(raw, 'parentId'),
    title: typeof raw.title === 'string' ? raw.title : '',
    status,
    state: isMatterStatusClosed(status) ? 'closed' : 'open',
    issueType: typeof raw.issueType === 'string' ? raw.issueType : 'task',
    ...optionalField(raw, 'kind'),
    ...optionalField(raw, 'priority'),
    areas: strings(raw.areas),
    labels: strings(raw.labels),
    ...optionalField(raw, 'milestone'),
    ...optionalField(raw, 'milestoneId'),
    ...optionalField(raw, 'startDate'),
    ...optionalField(raw, 'dueDate'),
    assignees,
    ...(assigneeNames.length > 0 ? { assigneeNames } : {}),
    ...(typeof raw.md === 'string' ? { md: raw.md } : {}),
    rev: optionalNumber(raw.rev) ?? 0,
    contentRev: optionalNumber(raw.contentRev) ?? 0,
    url: buildMatterIssueUrl(args.baseUrl, id),
    createdAt: optionalNumber(raw.createdAt) ?? 0,
    updatedAt: optionalNumber(raw.updatedAt) ?? 0
  }
}

export function mapMatterProject(input: unknown): MatterProject {
  const raw = recordOf(input)
  const updatedAt = optionalNumber(raw.updatedAt)
  return {
    id: typeof raw.id === 'string' ? raw.id : '',
    workspaceId: typeof raw.workspaceId === 'string' ? raw.workspaceId : '',
    key: typeof raw.key === 'string' ? raw.key : '',
    title: typeof raw.title === 'string' ? raw.title : '',
    status: typeof raw.status === 'string' ? raw.status : '',
    ...optionalField(raw, 'priority'),
    ...optionalField(raw, 'leadId'),
    ...(Array.isArray(raw.memberIds) ? { memberIds: strings(raw.memberIds) } : {}),
    ...(Array.isArray(raw.labels) ? { labels: strings(raw.labels) } : {}),
    ...optionalField(raw, 'startDate'),
    ...optionalField(raw, 'targetDate'),
    ...(updatedAt !== undefined ? { updatedAt } : {})
  }
}

/** Matter activity payloads: comment `{ commentId, md }`, bots/step `{ content }`, bots/report `{ summary }`, ask `{ question, steps }`. */
function payloadBodyOf(parsed: unknown): string | null {
  if (!isPlainRecord(parsed)) {
    return null
  }
  for (const key of ['md', 'body', 'text', 'content', 'summary', 'question']) {
    const value = optionalString(parsed[key])
    if (value) {
      return value
    }
  }
  return firstAskStepQuestion(parsed.steps)
}

function firstAskStepQuestion(steps: unknown): string | null {
  if (!Array.isArray(steps)) {
    return null
  }
  for (const step of steps) {
    if (typeof step === 'string' && step.trim()) {
      return step
    }
    if (isPlainRecord(step)) {
      const question = optionalString(step.question)
      if (question) {
        return question
      }
    }
  }
  return null
}

function parsePayload(raw: unknown): { body?: string | null } {
  if (!isPlainRecord(raw) || typeof raw.payloadJson !== 'string') {
    return {}
  }
  try {
    return { body: payloadBodyOf(JSON.parse(raw.payloadJson)) }
  } catch {
    return {}
  }
}

export function mapMatterActivity(raw: unknown[]): MatterIssueActivityItem[] {
  const items: MatterIssueActivityItem[] = []
  for (const entry of raw) {
    if (!isPlainRecord(entry)) {
      continue
    }
    const id = entry.id
    if (typeof id !== 'string') {
      continue
    }
    const { body } = parsePayload(entry)
    items.push({
      id,
      kind: typeof entry.kind === 'string' ? entry.kind : 'event',
      eventType: typeof entry.eventType === 'string' ? entry.eventType : '',
      seq: typeof entry.seq === 'number' ? entry.seq : 0,
      actorId: typeof entry.actorId === 'string' ? entry.actorId : '',
      ...(typeof entry.actorName === 'string' ? { actorName: entry.actorName } : {}),
      at: typeof entry.at === 'number' ? entry.at : 0,
      ...(body !== undefined ? { body } : {})
    })
  }
  return items
}

export function memberNameMap(rawMembers: unknown[]): Map<string, string> {
  const names = new Map<string, string>()
  for (const member of rawMembers) {
    if (
      isPlainRecord(member) &&
      typeof member.userId === 'string' &&
      typeof member.name === 'string'
    ) {
      names.set(member.userId, member.name)
    }
  }
  return names
}
