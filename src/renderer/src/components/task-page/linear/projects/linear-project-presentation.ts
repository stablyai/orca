import { getIntlLocale, translate } from '@/i18n/i18n'
import { uiDateTimeFormat } from '@/i18n/ui-intl-formatters'
import type { Translate } from '@/i18n/use-translate'
import type {
  LinearProjectDetail,
  LinearProjectSummary
} from '../../../../../../shared/linear/project-types'

export type LinearProjectPresentation = (LinearProjectDetail | LinearProjectSummary) & {
  summary?: string
  health?: unknown
  lead?: unknown
  members?: { id: string }[]
  teams?: { id: string }[]
  labels?: { id: string }[]
  milestones?: { id: string }[]
  resources?: { id: string }[]
  latestUpdate?: unknown
  lastUpdate?: unknown
}

export function linearProjectUnknownText(value: unknown): string | null {
  if (typeof value === 'string' && value.trim()) {
    return value.trim()
  }
  if (!value || typeof value !== 'object') {
    return null
  }
  const record = value as Record<string, unknown>
  for (const key of ['name', 'label', 'displayName', 'title', 'status', 'body']) {
    const text = record[key]
    if (typeof text === 'string' && text.trim()) {
      return text.trim()
    }
  }
  return null
}

const CALENDAR_DAY: Intl.DateTimeFormatOptions = { timeZone: 'UTC' }

export function linearProjectDateLabel(
  value: string | null | undefined,
  t?: Translate,
  intlLocale: string = getIntlLocale()
): string {
  if (!value) {
    return linearProjectNoneLabel(t)
  }
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) {
    return value
  }
  // Why: Linear sends start/target dates as a bare day, which parses as UTC midnight.
  return /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? uiDateTimeFormat(CALENDAR_DAY, intlLocale).format(date)
    : date.toLocaleDateString(intlLocale)
}

export function linearProjectPriorityLabel(
  priority: unknown,
  fallback: unknown,
  t?: Translate
): string {
  const fromFallback = linearProjectUnknownText(fallback)
  if (fromFallback) {
    return fromFallback
  }
  if (typeof priority === 'number') {
    return priority === 0 ? linearProjectNoneLabel(t) : `P${priority}`
  }
  return linearProjectUnknownText(priority) ?? linearProjectNoneLabel(t)
}

export function linearProjectNoneLabel(t: Translate = translate): string {
  return t('auto.components.linear.project.view.surfaces.8bbecb2510', 'None')
}

export function linearProjectBacklogLabel(t: Translate = translate): string {
  return t('auto.components.linear.project.view.surfaces.backlog', 'Backlog')
}

export function linearProjectProgressPercent(project: LinearProjectPresentation): number | null {
  const progress = typeof project.progress === 'number' ? project.progress : null
  if (progress === null || !Number.isFinite(progress)) {
    return null
  }
  return progress <= 1 ? Math.round(progress * 100) : Math.round(progress)
}

export function linearProjectMetadataLabels(
  values: unknown[] | undefined,
  limit: number
): string[] {
  if (!Array.isArray(values)) {
    return []
  }
  return values
    .map((value) => linearProjectUnknownText(value))
    .filter((value): value is string => Boolean(value))
    .slice(0, limit)
}

export type LinearProjectMetadataItem = { id: string; label: string }

export function linearProjectMetadataItems(
  values: { id: string }[] | undefined
): LinearProjectMetadataItem[] {
  return (values ?? []).flatMap((value) => {
    const label = linearProjectUnknownText(value)
    return label ? [{ id: value.id, label }] : []
  })
}

export function linearProjectWorkspaceLabel(
  workspaceSelection: string | null | undefined,
  workspaceName?: string
): string | null {
  return workspaceSelection === 'all' && workspaceName ? workspaceName : null
}
