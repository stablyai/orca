import type {
  UnifiedTaskItem,
  UnifiedTaskListResult,
  UnifiedTaskSourceDescriptor,
  UnifiedTaskSourceReport
} from '../../shared/work-items/unified-task-item'

export type UnifiedTaskSourcesResponse = {
  sources: UnifiedTaskSourceDescriptor[]
  scopedRepoId?: string
  scopedRepoName?: string
}

function formatSourceSummaryLine(report: UnifiedTaskSourceReport): string {
  const detail = report.message ? ` — ${report.message}` : ''
  return `${report.sourceId}\t${report.status}\t${report.itemCount} item(s)${detail}`
}

function formatTaskLine(item: UnifiedTaskItem): string {
  const repoSegment = item.repoName ? `\t[${item.repoName}]` : ''
  const urlSegment = item.url ? `\t${item.url}` : ''
  return `${item.sourceId}\t${item.key}\t${item.state}\t${item.title}${repoSegment}${urlSegment}`
}

export function formatUnifiedTaskSources(result: UnifiedTaskSourcesResponse): string {
  const lines: string[] = []
  if (result.scopedRepoName) {
    lines.push(`Scoped repository: ${result.scopedRepoName} (${result.scopedRepoId})`)
  }
  if (result.sources.length === 0) {
    lines.push('No task sources available.')
    return lines.join('\n')
  }
  for (const source of result.sources) {
    const flags = [
      source.kind,
      source.scope,
      source.visible ? 'visible' : 'hidden',
      source.supportsList ? 'cli-list' : 'ui-only'
    ]
    const matched =
      source.matchedRepoIds.length > 0 ? `\tmatched=${source.matchedRepoIds.length}` : ''
    const note = source.note ? `\t${source.note}` : ''
    lines.push(`${source.sourceId}\t${source.label}\t[${flags.join(', ')}]${matched}${note}`)
  }
  return lines.join('\n')
}

export function formatUnifiedTaskList(result: UnifiedTaskListResult): string {
  const lines: string[] = []
  if (result.items.length === 0) {
    lines.push('No tasks found.')
  } else {
    for (const item of result.items) {
      lines.push(formatTaskLine(item))
    }
  }
  const reportsWithDiagnostics = result.sources.filter(
    (report) => report.status !== 'ok' || Boolean(report.message)
  )
  if (reportsWithDiagnostics.length > 0) {
    lines.push('', 'Sources:')
    for (const report of result.sources) {
      lines.push(`  ${formatSourceSummaryLine(report)}`)
    }
  }
  return lines.join('\n')
}
