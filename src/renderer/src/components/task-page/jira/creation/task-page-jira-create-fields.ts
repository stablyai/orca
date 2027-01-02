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

export function getJiraCreateAllowedValueKey(
  value: NonNullable<JiraCreateField['allowedValues']>[number]
): string {
  return value.id ?? value.value ?? value.name ?? ''
}

type JiraCreateAllowedOption = {
  key: string
  label: string
  option: NonNullable<JiraCreateField['allowedValues']>[number]
}

export function getJiraCreateAllowedOptions(field: JiraCreateField): JiraCreateAllowedOption[] {
  const seen = new Set<string>()
  const options: JiraCreateAllowedOption[] = []
  for (const option of field.allowedValues ?? []) {
    const key = getJiraCreateAllowedValueKey(option)
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    options.push({ key, label: getJiraCreateAllowedValueLabel(option), option })
  }
  return options
}

export function isJiraMultiSelectCreateField(field: JiraCreateField): boolean {
  return field.schema?.type === 'array' && getJiraCreateAllowedOptions(field).length > 0
}

export function findJiraCreateAllowedValue(field: JiraCreateField, draftValue: string) {
  const allowed = field.allowedValues
  if (!allowed?.length) {
    return undefined
  }
  // Prefer id over value/name so a display label matching another option's id cannot shadow it.
  return (
    allowed.find((value) => value.id === draftValue) ??
    allowed.find((value) => value.value === draftValue) ??
    allowed.find((value) => value.name === draftValue)
  )
}

function appendUniqueAllowedOption(
  out: NonNullable<JiraCreateField['allowedValues']>,
  seen: Set<string>,
  option: NonNullable<JiraCreateField['allowedValues']>[number] | undefined
): void {
  if (!option) {
    return
  }
  const key = getJiraCreateAllowedValueKey(option)
  if (!key || seen.has(key)) {
    return
  }
  seen.add(key)
  out.push(option)
}

export function resolveJiraMultiSelectOptions(
  field: JiraCreateField,
  draftValue: string,
  { allowPartial = false }: { allowPartial?: boolean } = {}
): NonNullable<JiraCreateField['allowedValues']> {
  const trimmed = draftValue.trim()
  if (!trimmed || !isJiraMultiSelectCreateField(field)) {
    return []
  }
  const seen = new Set<string>()
  const resolved: NonNullable<JiraCreateField['allowedValues']> = []
  if (trimmed.startsWith('[')) {
    try {
      const parsed: unknown = JSON.parse(trimmed)
      if (Array.isArray(parsed) && parsed.every((entry) => typeof entry === 'string')) {
        for (const entry of parsed) {
          const match = findJiraCreateAllowedValue(field, entry.trim())
          if (!match && !allowPartial) {
            return []
          }
          appendUniqueAllowedOption(resolved, seen, match)
        }
        return resolved
      }
    } catch {
      // Fall through to literal option matching for non-JSON values.
    }
  }
  // Match the whole string before splitting so option names containing commas stay intact.
  const exact = findJiraCreateAllowedValue(field, trimmed)
  if (exact) {
    appendUniqueAllowedOption(resolved, seen, exact)
    return resolved
  }
  for (const part of trimmed.split(',')) {
    const candidate = part.trim()
    if (!candidate) {
      continue
    }
    const match = findJiraCreateAllowedValue(field, candidate)
    if (!match && !allowPartial) {
      return []
    }
    appendUniqueAllowedOption(resolved, seen, match)
  }
  return resolved
}

export function serializeJiraMultiSelectValues(keys: readonly string[]): string {
  const unique: string[] = []
  const seen = new Set<string>()
  for (const raw of keys) {
    const key = raw.trim()
    if (!key || seen.has(key)) {
      continue
    }
    seen.add(key)
    unique.push(key)
  }
  return unique.length > 0 ? JSON.stringify(unique) : ''
}

export function hasValidJiraCreateFieldValue(field: JiraCreateField, draftValue: string): boolean {
  if (isJiraMultiSelectCreateField(field)) {
    return resolveJiraMultiSelectOptions(field, draftValue).length > 0
  }
  if (field.schema?.type === 'array') {
    return draftValue.split(',').some((part) => part.trim().length > 0)
  }
  if (field.allowedValues?.length) {
    return Boolean(findJiraCreateAllowedValue(field, draftValue.trim()))
  }
  return draftValue.trim().length > 0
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
    if (isJiraMultiSelectCreateField(field)) {
      const serialized = serializeJiraMultiSelectValues(
        resolveJiraMultiSelectOptions(field, value, { allowPartial: true }).map(
          getJiraCreateAllowedValueKey
        )
      )
      if (serialized) {
        kept[field.key] = serialized
      }
    } else if (field.schema?.type === 'array') {
      kept[field.key] = value
    } else {
      const choice = findJiraCreateAllowedValue(field, value.trim())
      const key = choice ? getJiraCreateAllowedValueKey(choice) : ''
      if (key) {
        kept[field.key] = key
      }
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
  if (isJiraMultiSelectCreateField(field)) {
    const selected = resolveJiraMultiSelectOptions(field, trimmed)
    return selected.length > 0
      ? selected.map((option) =>
          getJiraCreateOptionPayload(option, getJiraCreateAllowedValueKey(option))
        )
      : undefined
  }
  if (field.schema?.type === 'array') {
    const parts = trimmed
      .split(',')
      .map((part) => part.trim())
      .filter(Boolean)
    return parts.length > 0 ? parts : undefined
  }
  if (field.allowedValues?.length) {
    const choice = findJiraCreateAllowedValue(field, trimmed)
    return choice ? getJiraCreateOptionPayload(choice, trimmed) : undefined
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

function buildJiraCreateCustomFields(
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
