import { foldSearchText } from '#shared/locale-lowercase-index'
import { foldLatinAccents } from '#shared/text/latin-accent-folding'
import {
  includesComposedSearchText,
  type ComposedSearchQuery
} from '#shared/quick-open/quick-open-path-search'

// Bound indexed fields so lowercasing/includes cannot scale with multi-MB prompts.
const AUTOMATION_LIST_SEARCH_NAME_MAX_CODE_UNITS = 512
const AUTOMATION_LIST_SEARCH_PROJECT_MAX_CODE_UNITS = 1_024
const AUTOMATION_LIST_SEARCH_WORKSPACE_MAX_CODE_UNITS = 512
const AUTOMATION_LIST_SEARCH_AGENT_MAX_CODE_UNITS = 128
const AUTOMATION_LIST_SEARCH_HOST_MAX_CODE_UNITS = 256
/** At most the first 2,048 prompt characters are searchable. */
const AUTOMATION_LIST_SEARCH_PROMPT_MAX_CODE_UNITS = 2_048

/** Indexed when a local automation has no resolved project so "unknown" still matches. */
const AUTOMATION_LIST_SEARCH_UNKNOWN_PROJECT = 'unknown project'

export type AutomationListSearchFields = {
  name: string
  project: string
  prompt: string
  workspace?: string | null
  agent?: string | null
  host?: string | null
}

/** Folded, length-capped fields ready for substring match. */
export type AutomationListSearchIndex = {
  name: string
  project: string
  workspace: string
  agent: string
  host: string
  prompt: string
}

/** Cheapest field first so the prompt prefix is scanned least often. */
const SEARCH_FIELD_CAPS: readonly (readonly [keyof AutomationListSearchIndex, number])[] = [
  ['name', AUTOMATION_LIST_SEARCH_NAME_MAX_CODE_UNITS],
  ['agent', AUTOMATION_LIST_SEARCH_AGENT_MAX_CODE_UNITS],
  ['host', AUTOMATION_LIST_SEARCH_HOST_MAX_CODE_UNITS],
  ['workspace', AUTOMATION_LIST_SEARCH_WORKSPACE_MAX_CODE_UNITS],
  ['project', AUTOMATION_LIST_SEARCH_PROJECT_MAX_CODE_UNITS],
  ['prompt', AUTOMATION_LIST_SEARCH_PROMPT_MAX_CODE_UNITS]
]

/** Avoid splitting a surrogate pair at the cap boundary. */
function truncateAutomationListSearchField(value: string, maxCodeUnits: number): string {
  if (value.length <= maxCodeUnits) {
    return value
  }
  let end = maxCodeUnits
  const last = value.charCodeAt(end - 1)
  // Avoid leaving an unmatched high surrogate at the end of the prefix.
  if (last >= 0xd800 && last <= 0xdbff) {
    end -= 1
  }
  return value.slice(0, end)
}

function normalizeAutomationListSearchField(
  value: string | null | undefined,
  maxCodeUnits: number
): string {
  if (value == null || value === '') {
    return ''
  }
  // Accents fold too, so `revision` finds "Revisión"; the query folds the same way.
  return foldLatinAccents(foldSearchText(truncateAutomationListSearchField(value, maxCodeUnits)))
}

export function buildAutomationListSearchIndex(
  fields: AutomationListSearchFields
): AutomationListSearchIndex {
  const index = {} as AutomationListSearchIndex
  for (const [field, maxCodeUnits] of SEARCH_FIELD_CAPS) {
    index[field] = normalizeAutomationListSearchField(fields[field], maxCodeUnits)
  }
  return index
}

export function buildAutomationProjectSearchText(parts: {
  displayName?: string | null
  path?: string | null
}): string {
  const joined = [parts.displayName, parts.path]
    .map((part) => part?.trim() ?? '')
    .filter(Boolean)
    .join(' ')
  return joined || AUTOMATION_LIST_SEARCH_UNKNOWN_PROJECT
}

export function automationListSearchIndexMatches(
  index: AutomationListSearchIndex,
  query: ComposedSearchQuery
): boolean {
  for (const [field] of SEARCH_FIELD_CAPS) {
    if (includesComposedSearchText(index[field], query)) {
      return true
    }
  }
  return false
}

/** Fingerprint only capped search fields so equivalent refreshes reuse indexes and large prompts keep bounded cost. */
export function buildAutomationListSearchFingerprint(
  sources: readonly AutomationListSearchFields[],
  keys?: readonly string[]
): string {
  let fingerprint = ''
  for (let i = 0; i < sources.length; i += 1) {
    if (i > 0) {
      fingerprint += '\u0000'
    }
    const source = sources[i]
    if (!source) {
      continue
    }
    fingerprint += keys?.[i] ?? ''
    for (const [field, maxCodeUnits] of SEARCH_FIELD_CAPS) {
      fingerprint += `\u0001${truncateAutomationListSearchField(source[field] ?? '', maxCodeUnits)}`
    }
  }
  return fingerprint
}
