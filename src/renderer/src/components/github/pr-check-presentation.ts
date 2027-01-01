import { getIntlLocale, translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { getCheckConclusion } from '@/components/github/pr-check-counts'
import type {
  PRCheckAnnotation,
  PRCheckDetail,
  PRCheckJob
} from '#shared/github/checks/check-types'
import { getWorkflowJobIdentity } from '#shared/source-control/checks/workflow-job-identity'

export function getCheckStatusLabel(check: PRCheckDetail, t: Translate = translate): string {
  if (check.gitlabAllowedFailure === true && check.conclusion === 'neutral') {
    return t('checks.gitlabAllowedFailure', 'Allowed to fail')
  }
  const conclusion = getCheckConclusion(check)
  if (conclusion === 'success') {
    return t('auto.components.github.prCheckPresentation.successful', 'Successful')
  }
  if (conclusion === 'failure') {
    return t('auto.components.editor.CheckRunDetailsPanel.4c8e1b2d73', 'Failed')
  }
  if (conclusion === 'cancelled') {
    return t('auto.components.editor.CheckRunDetailsPanel.91a4c7e2b0', 'Cancelled')
  }
  if (conclusion === 'timed_out') {
    return t('auto.components.editor.CheckRunDetailsPanel.2f6d8a1c45', 'Timed out')
  }
  if (conclusion === 'action_required') {
    return t('auto.components.editor.CheckRunDetailsPanel.actionRequired', 'Action required')
  }
  if (conclusion === 'neutral') {
    return t('auto.components.editor.CheckRunDetailsPanel.5a1c8e3d67', 'Neutral')
  }
  if (conclusion === 'skipped') {
    return t('auto.components.editor.CheckRunDetailsPanel.7b3e9d4f12', 'Skipped')
  }
  if (check.status === 'queued') {
    return t('auto.components.right.sidebar.checks.panel.content.b4e8a1c902', 'Queued')
  }
  if (check.status === 'in_progress') {
    return t('auto.components.github.prCheckPresentation.inProgress', 'In progress')
  }
  return t('auto.components.editor.CheckRunDetailsPanel.3d9f2b8e14', 'Pending')
}

export function isGitLabAllowedFailureJob(check: PRCheckDetail, job: PRCheckJob): boolean {
  return (
    check.gitlabAllowedFailure === true &&
    check.conclusion === 'neutral' &&
    job.conclusion === 'neutral' &&
    check.gitlabJobId !== undefined &&
    job.id === check.gitlabJobId
  )
}

export function getCheckDetailsKey(check: PRCheckDetail): string {
  if (check.checkRunId != null) {
    return String(check.checkRunId)
  }
  if (check.workflowRunId != null) {
    return getWorkflowJobIdentity(check)
  }
  return check.url ?? check.name
}

// Why: check annotations carry no id, so identify them by the fields that make one distinct.
function getCheckAnnotationKey(annotation: PRCheckAnnotation): string {
  return [
    annotation.path ?? '',
    annotation.startLine ?? '',
    annotation.endLine ?? '',
    annotation.annotationLevel ?? '',
    annotation.title ?? '',
    annotation.message
  ].join('\0')
}

// Disambiguate same-named matrix jobs by other fields when GitHub omits ids.
function getCheckJobKey(job: PRCheckJob): string {
  return job.id !== null
    ? String(job.id)
    : [job.name, job.url ?? '', job.startedAt ?? '', job.completedAt ?? ''].join('\0')
}

// Why: identical twins are indistinguishable, so suffix repeats to keep list keys unique.
function withUniqueKeys<T>(items: T[], getKey: (item: T) => string): { key: string; item: T }[] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const base = getKey(item)
    const repeat = seen.get(base) ?? 0
    seen.set(base, repeat + 1)
    return { key: repeat === 0 ? base : `${base}#${repeat}`, item }
  })
}

export function getKeyedCheckAnnotations(
  annotations: PRCheckAnnotation[]
): { key: string; item: PRCheckAnnotation }[] {
  return withUniqueKeys(annotations, getCheckAnnotationKey)
}

export function getKeyedCheckJobs(jobs: PRCheckJob[]): { key: string; item: PRCheckJob }[] {
  return withUniqueKeys(jobs, getCheckJobKey)
}

export function formatCheckTimestamp(
  input: string | null | undefined,
  intlLocale: string = getIntlLocale()
): string | null {
  if (!input) {
    return null
  }
  const date = new Date(input)
  if (Number.isNaN(date.getTime())) {
    return null
  }
  return date.toLocaleString(intlLocale, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit'
  })
}
