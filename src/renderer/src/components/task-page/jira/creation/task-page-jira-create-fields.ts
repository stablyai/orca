import { buildJiraCreateTextAdf } from '#shared/jira/jira-create-adf'
import type { JiraCreateField } from '#shared/jira/jira-types'

// 'assignee' is system here because the dialog renders a dedicated picker for it.
const JIRA_CREATE_SYSTEM_FIELD_KEYS = new Set([
  'project',
  'issuetype',
  'summary',
  'description',
  'assignee'
])

const JIRA_ASSIGNEE_FIELD_KEY = 'assignee'

// Jira rejects fields absent from the create screen.
export function hasJiraAssigneeCreateField(fields: readonly JiraCreateField[]): boolean {
  return fields.some((field) => field.key === JIRA_ASSIGNEE_FIELD_KEY)
}

export function isVisibleJiraCreateField(field: JiraCreateField): boolean {
  return field.required && !JIRA_CREATE_SYSTEM_FIELD_KEYS.has(field.key)
}

/** User fields lack allowedValues; schema type distinguishes scalar/array users from free text. */
function isJiraUserCreateField(field: JiraCreateField): boolean {
  return (
    field.schema?.type === 'user' ||
    (field.schema?.type === 'array' && field.schema?.items === 'user')
  )
}

/** The picker holds one user; user arrays retain the comma-separated text path until multi-user input is supported. */
export function isJiraScalarUserCreateField(field: JiraCreateField): boolean {
  return field.schema?.type === 'user'
}

export function isJiraMultilineCreateField(field: JiraCreateField): boolean {
  const type = field.schema?.type
  return (
    !field.allowedValues?.length &&
    type !== 'user' &&
    type !== 'issuelink' &&
    type !== 'array' &&
    type !== 'number' &&
    (field.schema?.custom?.includes(':textarea') || type === 'textarea')
  )
}

/** Send user-field keys because the host cannot infer user IDs from string values. */
function getJiraUserCreateFieldKeys(fields: readonly JiraCreateField[]): string[] {
  return fields.filter(isJiraUserCreateField).map((field) => field.key)
}

export function getJiraCreateAllowedValueLabel(
  value: NonNullable<JiraCreateField['allowedValues']>[number]
): string {
  return value.name ?? value.value ?? value.id ?? 'Option'
}

export function findJiraCreateAllowedValue(field: JiraCreateField, draftValue: string) {
  return field.allowedValues?.find((value) => {
    return value.id === draftValue || value.value === draftValue || value.name === draftValue
  })
}

/** Values of fields the new type does not show are dropped too: a user picker forgets the name when it unmounts. */
export function keepOfferedJiraChoices(
  fields: readonly JiraCreateField[],
  values: Record<string, string>
): Record<string, string> {
  const kept: Record<string, string> = {}
  for (const field of fields.filter(isVisibleJiraCreateField)) {
    const value = values[field.key]
    if (!value) {
      continue
    }
    if (!field.allowedValues?.length) {
      kept[field.key] = value
      continue
    }
    if (field.schema?.type === 'array') {
      const parts = value.split(',')
      kept[field.key] = parts
        .filter((part) => findJiraCreateAllowedValue(field, part.trim()))
        .join(',')
        .trim()
    } else {
      const choice = findJiraCreateAllowedValue(field, value.trim())
      kept[field.key] = choice?.id ?? choice?.value ?? choice?.name ?? ''
    }
  }
  return kept
}

export function getJiraCreateOptionPayload(
  value: NonNullable<JiraCreateField['allowedValues']>[number] | undefined,
  fallback: string
): Record<string, string> | string {
  if (value?.id) {
    return { id: value.id }
  }
  if (value?.value) {
    return { value: value.value }
  }
  if (value?.name) {
    return { name: value.name }
  }
  return fallback
}

function buildJiraCreateFieldValue(field: JiraCreateField, draftValue: string): unknown {
  const trimmed = draftValue.trim()
  if (!trimmed) {
    return undefined
  }
  if (isJiraScalarUserCreateField(field)) {
    return trimmed
  }
  // Why: Jira rejects a bare issue key, which blocks creating a sub-task.
  if (field.schema?.type === 'issuelink') {
    return { key: trimmed }
  }
  if (field.schema?.type === 'array') {
    const parts = trimmed
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    if (field.allowedValues?.length) {
      return parts.map((part) =>
        getJiraCreateOptionPayload(findJiraCreateAllowedValue(field, part), part)
      )
    }
    return parts
  }
  if (field.allowedValues?.length) {
    return getJiraCreateOptionPayload(findJiraCreateAllowedValue(field, trimmed), trimmed)
  }
  if (field.schema?.type === 'number') {
    const numberValue = Number(trimmed)
    return Number.isFinite(numberValue) ? numberValue : trimmed
  }
  if (isJiraMultilineCreateField(field)) {
    return buildJiraCreateTextAdf(trimmed)
  }
  return trimmed
}

export function buildJiraCreateCustomFields(
  fields: readonly JiraCreateField[],
  values: Record<string, string>
): Record<string, unknown> | undefined {
  const customFields: Record<string, unknown> = {}
  for (const field of fields) {
    const value = buildJiraCreateFieldValue(field, values[field.key] ?? '')
    if (value !== undefined) {
      customFields[field.key] = value
    }
  }
  return Object.keys(customFields).length > 0 ? customFields : undefined
}

// Only populated user fields require the remote user-field capability.
export function buildJiraCreateSubmission(
  fields: readonly JiraCreateField[],
  values: Record<string, string>,
  assigneeAccountId?: string | null
): { customFields?: Record<string, unknown>; userFieldKeys?: string[] } {
  const customFields = { ...buildJiraCreateCustomFields(fields, values) }
  if (assigneeAccountId) {
    customFields[JIRA_ASSIGNEE_FIELD_KEY] = assigneeAccountId
  }
  const userFieldKeys = getJiraUserCreateFieldKeys(fields).filter(
    (key) => customFields[key] !== undefined
  )
  if (assigneeAccountId) {
    userFieldKeys.push(JIRA_ASSIGNEE_FIELD_KEY)
  }
  return {
    customFields: Object.keys(customFields).length > 0 ? customFields : undefined,
    userFieldKeys: userFieldKeys.length > 0 ? userFieldKeys : undefined
  }
}
