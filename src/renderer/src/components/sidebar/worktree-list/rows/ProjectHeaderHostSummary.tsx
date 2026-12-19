import React from 'react'
import type { ProjectHeaderHostSummary } from './project-header-host-context'

function formatHostEntry(host: ProjectHeaderHostSummary['hosts'][number]): string {
  return host.count > 0 ? `${host.label} ${host.count}` : host.label
}

export function ProjectHeaderHostSummaryLabel({
  summary
}: {
  summary: ProjectHeaderHostSummary
}): React.JSX.Element {
  const text = summary.hosts.map(formatHostEntry).join(' · ')
  return (
    <span
      data-project-host-summary=""
      title={summary.hosts.map((host) => `${host.label}: ${host.count}`).join('\n')}
      className="min-w-0 max-w-40 shrink truncate text-2xs leading-4 text-muted-foreground"
    >
      {text}
    </span>
  )
}
