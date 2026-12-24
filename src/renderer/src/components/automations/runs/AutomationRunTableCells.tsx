import React from 'react'
import { cn } from '@/lib/class-names'
import { unpricedCostLabel } from '@/components/stats/unpriced-cost-label'
import { LIST_TABLE_SPAN_TRACKS_CLASS } from '@/lib/list-interaction/list-table-layout'
import { useIntlLocale, useTranslate } from '@/i18n/use-translate'
import type {
  AutomationRun,
  AutomationRunStatus
} from '../../../../../shared/automations/history/automation-run'
import type { Worktree } from '../../../../../shared/worktree/types'
import {
  getAutomationPrecheckSkipDetail,
  type AutomationPrecheckSkipDetail
} from '../../../../../shared/automations/launch/automation-precheck'
import type { AutomationRunsDashboardRun } from './automation-runs-dashboard-model'
import {
  formatAutomationDateTime,
  formatAutomationPrecheckSkipDetail
} from '../automation-page-parts'
import { formatAutomationCost, getAutomationUsageStatusLabel } from './automation-usage-model'
import { AutomationRunStatusLabel } from './AutomationRunStatusDot'
import { formatAutomationRunLabel } from './automation-run-identity-label'
import { automationRunOccurrenceLabel } from './automation-run-occurrences'
import { getAutomationRunWorkspaceDisplay } from './automation-run-workspace-display'
import type { AutomationRunSessionState } from '../../../../../shared/automations/history/automation-run-session'
import { RunSessionStatus } from '../run-session/RunSessionStatus'

// Run | Result | Workspace | Spend — shared by an automation's history and the Runs page.
export const AUTOMATION_RUN_TABLE_GRID_CLASS = `grid ${LIST_TABLE_SPAN_TRACKS_CLASS} grid-cols-[minmax(9rem,1fr)_minmax(6rem,8.5rem)_minmax(8rem,1.2fr)_minmax(4rem,5rem)] gap-3`
// The Runs page adds the automation after the run.
export const AUTOMATION_RUNS_DASHBOARD_GRID_CLASS = `grid ${LIST_TABLE_SPAN_TRACKS_CLASS} grid-cols-[minmax(8rem,.8fr)_minmax(10rem,1.2fr)_minmax(6rem,8.5rem)_minmax(8rem,1fr)_minmax(4rem,5rem)] gap-3`

export function AutomationRunTableHeaderCells({
  withAutomation = false
}: {
  withAutomation?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <>
      <div>{t('auto.components.automations.AutomationRunHistory.8faaa00726', 'Run')}</div>
      {withAutomation ? (
        <div>
          {t('auto.components.automations.AutomationRunsDashboard.automation', 'Automation')}
        </div>
      ) : null}
      <div>{t('auto.components.automations.runTable.result', 'Result')}</div>
      <div>{t('auto.components.automations.AutomationRunHistory.149c0b49c7', 'Workspace')}</div>
      <div className="text-right">
        {t('auto.components.automations.AutomationRunHistory.86a248187e', 'Spend')}
      </div>
    </>
  )
}

// Row-size estimates add this for folded runs, which render the occurrence line.
export const AUTOMATION_RUN_OCCURRENCE_LINE_PX = 20

type RunCellsProps = {
  worktree: Pick<Worktree, 'displayName'> | null
} & (
  | { run: AutomationRun; automationName?: never }
  | { run: AutomationRunsDashboardRun; automationName: string }
)

export const AutomationRunTableCells = React.memo(function AutomationRunTableCells({
  run,
  automationName,
  worktree
}: RunCellsProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  return (
    <>
      <AutomationRunIdentityCell
        runNumber={run.runNumber}
        scheduledFor={run.scheduledFor}
        occurrenceCount={run.occurrenceCount}
        lastOccurrenceAt={run.lastOccurrenceAt}
      />
      {automationName !== undefined ? (
        <div className="min-w-0 truncate" title={automationName}>
          {automationName}
        </div>
      ) : null}
      <AutomationRunResultCell
        status={run.status}
        session={run.session}
        precheckSkipDetail={
          automationName === undefined
            ? getAutomationPrecheckSkipDetail(run)
            : run.precheckSkipDetail
        }
      />
      <AutomationRunWorkspaceCell
        workspaceId={run.workspaceId}
        workspaceDisplayName={run.workspaceDisplayName}
        worktree={worktree}
      />
      {automationName === undefined ? (
        <AutomationRunSpendCell
          estimatedCostUsd={run.usage?.estimatedCostUsd ?? null}
          hasUnpricedModels={run.usage?.hasUnpricedModels}
          usageKnown={run.usage?.status === 'known'}
          title={getAutomationUsageStatusLabel(run.usage, t, intlLocale)}
        />
      ) : (
        <AutomationRunSpendCell
          estimatedCostUsd={run.estimatedCostUsd}
          hasUnpricedModels={run.hasUnpricedModels}
          usageKnown={run.usageKnown}
          title={
            run.hasUnpricedModels
              ? unpricedCostLabel(formatAutomationCost(run, t), run, t)
              : undefined
          }
        />
      )}
    </>
  )
})

function AutomationRunIdentityCell(
  run: Pick<AutomationRun, 'runNumber' | 'scheduledFor' | 'occurrenceCount' | 'lastOccurrenceAt'>
): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  const hasNumber = typeof run.runNumber === 'number'
  const occurrenceLabel = automationRunOccurrenceLabel(run, t, intlLocale)
  return (
    <div className="min-w-0">
      <div className="truncate font-medium">{formatAutomationRunLabel(run, t, intlLocale)}</div>
      {hasNumber ? (
        <div className="mt-0.5 truncate text-xs text-muted-foreground">
          {formatAutomationDateTime(run.scheduledFor, t, intlLocale)}
        </div>
      ) : null}
      {/* The row's own date is the first occurrence; only this line says it recurred. */}
      {occurrenceLabel ? (
        <div
          data-testid="automation-run-occurrences"
          className="mt-1 truncate text-xs text-foreground"
        >
          {occurrenceLabel}
        </div>
      ) : null}
    </div>
  )
}

function AutomationRunResultCell({
  status,
  session,
  precheckSkipDetail
}: {
  status: AutomationRunStatus
  /** The run session's timer or why it closed, under the result. */
  session?: AutomationRunSessionState
  precheckSkipDetail: AutomationPrecheckSkipDetail | null
}): React.JSX.Element {
  const t = useTranslate()
  const detail = precheckSkipDetail
    ? formatAutomationPrecheckSkipDetail(precheckSkipDetail, t)
    : null
  return (
    <div className="flex min-w-0 flex-col items-start">
      {/* Bound the width so a long translation truncates instead of overflowing into Workspace. */}
      <AutomationRunStatusLabel status={status} className="max-w-full" />
      <RunSessionStatus session={session} className="mt-0.5 max-w-full" />
      {detail ? (
        <div className="mt-0.5 max-w-full truncate text-xs text-muted-foreground" title={detail}>
          {detail}
        </div>
      ) : null}
    </div>
  )
}

function AutomationRunWorkspaceCell(
  props: Pick<AutomationRun, 'workspaceId' | 'workspaceDisplayName'> & {
    worktree: RunCellsProps['worktree']
  }
): React.JSX.Element {
  const t = useTranslate()
  const display = getAutomationRunWorkspaceDisplay({ run: props, worktree: props.worktree }, t)
  return (
    <div
      className={cn(
        'min-w-0 truncate',
        display.muted ? 'text-muted-foreground' : 'text-foreground'
      )}
      title={display.title}
    >
      {display.rowLabel}
    </div>
  )
}

const AutomationRunSpendCell = React.memo(function AutomationRunSpendCell({
  estimatedCostUsd,
  hasUnpricedModels,
  usageKnown,
  title
}: {
  estimatedCostUsd: number | null
  hasUnpricedModels?: boolean
  usageKnown: boolean
  title?: string
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div
      className={cn(
        'text-right tabular-nums',
        usageKnown ? 'text-foreground' : 'text-muted-foreground'
      )}
      title={title}
    >
      {formatAutomationCost({ estimatedCostUsd, hasUnpricedModels }, t)}
    </div>
  )
})
