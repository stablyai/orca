import type React from 'react'
import { useTranslate } from '@/i18n/use-translate'
import {
  agentStatusEvidenceObservedAt,
  isFreshNonDoneAgentStatus
} from '../../../../shared/agent-status/contracts/agent-status-freshness'
import { useWorktreeAgentRows } from '../sidebar/workspace-card/activity/useWorktreeAgentRows'
import { TimeAgo } from './QuiboHealthTables'

/** What the agent in this workspace does now, or when the workspace last did something. */
export function QuiboPipelineActivity({
  workspaceId,
  lastActivityAt
}: {
  workspaceId: string
  lastActivityAt: number | null
}): React.JSX.Element | null {
  const t = useTranslate()
  const live = useWorktreeAgentRows(workspaceId)
    .map(({ entry }) => entry)
    .filter((entry) => isFreshNonDoneAgentStatus(entry))
    .sort(
      (a, b) =>
        Number(b.state === 'working') - Number(a.state === 'working') ||
        agentStatusEvidenceObservedAt(b) - agentStatusEvidenceObservedAt(a)
    )[0]
  const line = 'mt-0.5 flex min-w-0 items-center gap-1 text-2xs text-muted-foreground'
  if (!live) {
    return lastActivityAt ? (
      <div className={line}>
        {t('quibo.shell.factory.lastActivity', 'Last activity')}
        <TimeAgo at={new Date(lastActivityAt).toISOString()} />
      </div>
    ) : null
  }
  if (live.state !== 'working') {
    return (
      <div className={line}>{t('quibo.shell.factory.agentWaits', 'Its agent waits for you')}</div>
    )
  }
  return (
    <div className={line} title={live.toolInput || undefined}>
      <span className="shrink-0">{t('quibo.shell.factory.agentWorking', 'Working')}</span>
      {live.toolName ? (
        <>
          <span aria-hidden>·</span>
          <span className="shrink-0">{live.toolName}</span>
          {live.toolInput ? <span className="truncate font-mono">{live.toolInput}</span> : null}
        </>
      ) : null}
    </div>
  )
}
