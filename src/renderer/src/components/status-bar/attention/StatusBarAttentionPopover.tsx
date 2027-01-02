import React, { Fragment } from 'react'
import { AlertCircle, CheckCircle2, Loader2, RotateCcw, Server, Sparkles } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { OrcaLogoSettingsIcon } from '@/components/settings/page/orca-logo-settings-icon'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import { MiddleEllipsisLabel } from '../../new-workspace/run-target/MiddleEllipsisLabel'
import { AgentCliUpdateBatchActions } from '../updates/AgentCliUpdateBatchActions'
import {
  agentCliUpdateGroupsNamed,
  AgentCliUpdateList,
  type AgentCliUpdateGroup,
  type AgentCliUpdateRow
} from '../updates/AgentCliUpdateList'
import type { AppUpdateFailure } from '../../maintenance/update-card/app-update-failure'
import { AppUpdateProgressLabel } from '../../maintenance/update-card/AppUpdateProgress'
import { StatusBarListRow } from '../updates/StatusBarListRow'
import type { ResumeHostSummary } from './attention-summary'
import type { AttentionUpdateId, AttentionUpdateNotice } from './attention-update-notices'

export type AttentionHostRow = Readonly<{
  key: string
  name: string | null
  summary: ResumeHostSummary
  /** Changes whenever the host publishes an answer or its occurrence is replaced. */
  revision: string
}>

export type AttentionPopoverActions = Readonly<{
  onShowHost: (key: string) => void
  onResumeHost: (key: string) => void
  onRetryHost: (key: string) => void
  onResumeAll: () => void
  onOpenUpdate: (id: AttentionUpdateId) => void
  onUpdateCli: (row: AgentCliUpdateRow) => void
  onUpdateAllClis: () => void
  onRetryFailedClis: () => void
  /** Null while a retry already runs, or would restart Orca under a CLI update. */
  onRetryApp: ((failure: AppUpdateFailure) => void) | null
  onShowAppFailure: (failure: AppUpdateFailure) => void
}>

const ICON = 'size-3.5 shrink-0'

/** "Resume, build-box": repeated row buttons stay distinct for assistive tech. */
function actionFor(action: string, name: string, t: Translate): string {
  return t('statusBar.attention.actionFor', '{{action}}, {{name}}', {
    action,
    name
  })
}

function SectionHeading({
  label,
  action
}: {
  label: string
  action?: React.ReactNode
}): React.JSX.Element {
  // Same end inset as the rows, so a heading action lines up with their buttons.
  return (
    <div className="col-span-full flex min-h-7 items-center justify-between gap-2 ps-2 pe-1.5 not-first:mt-1.5">
      <span className="text-2xs font-medium text-muted-foreground">{label}</span>
      <span className="flex flex-wrap justify-end gap-1">{action}</span>
    </div>
  )
}

type HostLine = {
  id: string
  icon: React.ReactNode
  status: string
  failed?: boolean
  action?: 'resume' | 'retry'
}

function hostLines(summary: ResumeHostSummary, t: Translate): HostLine[] {
  const lines: HostLine[] = []
  if (summary.running) {
    lines.push({
      id: 'running',
      icon: (
        <Loader2
          className={`${ICON} animate-spin text-muted-foreground motion-reduce:animate-none`}
        />
      ),
      status: t('statusBar.attention.resumingProgress', 'Resuming {{done}}/{{total}}', {
        done: summary.running.done,
        total: summary.running.total
      })
    })
  }
  if (summary.pendingIds.length > 0) {
    lines.push({
      id: 'pending',
      icon: <RotateCcw className={`${ICON} text-muted-foreground`} />,
      status: t('sidebar.agentSummary.agentCount', '{{count}} agents', {
        count: summary.pendingIds.length,
        defaultValue_one: '{{count}} agent'
      }),
      action: 'resume'
    })
  }
  if (summary.failureIds.length > 0) {
    const count = summary.failureIds.length
    lines.push({
      id: 'failed',
      icon: <AlertCircle className={`${ICON} text-status-warning-text`} />,
      // An unconfirmed agent may still be working, so it reads "to check", never "failed".
      status: summary.unconfirmed
        ? t('statusBar.attention.toCheck', '{{count}} to check', {
            count,
            defaultValue_one: '{{count}} to check'
          })
        : t('statusBar.attention.failed', '{{count}} failed', {
            count,
            defaultValue_one: '{{count}} failed'
          }),
      failed: !summary.unconfirmed,
      action: summary.retryIds.length > 0 ? 'retry' : undefined
    })
  }
  if (summary.resumed > 0) {
    lines.push({
      id: 'resumed',
      icon: <CheckCircle2 className={`${ICON} text-status-success`} />,
      status: t('statusBar.attention.resumed', '{{count}} resumed', {
        count: summary.resumed,
        defaultValue_one: '{{count}} resumed'
      })
    })
  }
  return lines
}

function UpdateRow({
  notice,
  actions
}: {
  notice: AttentionUpdateNotice
  actions: AttentionPopoverActions
}): React.JSX.Element {
  const t = useTranslate()
  const { app } = notice
  const Icon = app ? OrcaLogoSettingsIcon : notice.id === 'skills' ? Sparkles : Server
  const failure = app?.failure
  const running = app?.phase === 'downloading' || app?.phase === 'checking'
  return (
    <StatusBarListRow
      icon={<Icon className={app ? 'size-4' : ICON} />}
      name={notice.name}
      detail={running || failure ? undefined : notice.tooltip}
      target={notice.name}
      version={app?.version}
      status={
        app?.phase === 'downloading' ? (
          <AppUpdateProgressLabel />
        ) : app?.phase === 'failed' && app.downloadFailed ? (
          t('statusBar.attention.downloadFailed', 'Download failed')
        ) : (
          notice.status
        )
      }
      failed={notice.failed}
      onShowFailure={failure ? () => actions.onShowAppFailure(failure) : undefined}
      action={
        running
          ? null
          : failure
            ? {
                label:
                  failure.phase === 'install'
                    ? t('auto.components.UpdateCard.2c2d3e03ca', 'Try Again')
                    : t('statusBar.attention.retry', 'Retry'),
                disabled: !actions.onRetryApp,
                onClick: () => actions.onRetryApp?.(failure)
              }
            : {
                label: t('statusBar.attention.open', 'Open'),
                onClick: () => actions.onOpenUpdate(notice.id)
              }
      }
    />
  )
}

export function StatusBarAttentionPopoverBody({
  hosts,
  notices,
  cliGroups,
  busy,
  actions
}: {
  hosts: readonly AttentionHostRow[]
  notices: readonly AttentionUpdateNotice[]
  cliGroups: readonly AgentCliUpdateGroup[]
  /** Computers that refused a Resume or Retry because another action is still running there. */
  busy: ReadonlySet<string>
  actions: AttentionPopoverActions
}): React.JSX.Element {
  const t = useTranslate()
  const busyLabel = t('statusBar.attention.busy', 'Busy')
  const hostName = (host: AttentionHostRow): string =>
    host.name ?? t('agentCliUpdate.thisComputer', 'This computer')
  const busyNames = hosts.filter((host) => busy.has(host.key)).map(hostName)
  const resumable = hosts.filter((host) => host.summary.pendingIds.length > 0).length
  const resume = t('statusBar.attention.resume', 'Resume')
  const retry = t('statusBar.attention.retry', 'Retry')
  const sections: React.ReactNode[] = []
  if (hosts.length > 0) {
    sections.push(
      <Fragment key="agents">
        <SectionHeading
          label={t('statusBar.attention.agents', 'Agents')}
          action={
            resumable > 1 ? (
              <Button type="button" variant="outline" size="xs" onClick={actions.onResumeAll}>
                {t('statusBar.attention.resumeAll', 'Resume all')}
              </Button>
            ) : null
          }
        />
        {/* Says which computer refused, since the popover stays open instead of closing. */}
        <span role="status" className="sr-only">
          {busyNames.length > 0
            ? t('statusBar.attention.busyOn', 'Busy: {{names}}', {
                names: busyNames.join(', ')
              })
            : ''}
        </span>
        {hosts.flatMap((host) => {
          const name = hostName(host)
          const hostBusy = busy.has(host.key)
          return hostLines(host.summary, t).map((line) => (
            <StatusBarListRow
              key={`${host.key}:${line.id}`}
              icon={line.icon}
              name={
                // Opens the host's resume list, where single agents can be picked.
                <button
                  type="button"
                  title={name}
                  aria-label={actionFor(
                    t('statusBar.attention.showAgents', 'Show agents'),
                    name,
                    t
                  )}
                  className="-mx-1 flex min-w-0 flex-1 cursor-pointer items-center rounded px-1 text-start hover:bg-accent focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  onClick={() => actions.onShowHost(host.key)}
                >
                  <MiddleEllipsisLabel text={name} />
                </button>
              }
              // Another action still runs there; the button stays so it can be pressed again.
              target={name}
              status={hostBusy && line.action ? busyLabel : line.status}
              failed={line.failed && !hostBusy}
              action={
                line.action && {
                  label: line.action === 'resume' ? resume : retry,
                  onClick: () =>
                    line.action === 'resume'
                      ? actions.onResumeHost(host.key)
                      : actions.onRetryHost(host.key)
                }
              }
            />
          ))
        })}
      </Fragment>
    )
  }
  const cliRows = cliGroups.flatMap((group) => group.rows)
  if (notices.length + cliRows.length > (hosts.length > 0 ? 0 : 1)) {
    sections.push(
      <SectionHeading
        key="updates"
        label={t('statusBar.attention.updates', 'Updates')}
        action={
          <AgentCliUpdateBatchActions
            rows={cliRows}
            onUpdateAll={actions.onUpdateAllClis}
            onRetryFailed={actions.onRetryFailedClis}
          />
        }
      />
    )
  }
  const noticeRows = notices.map((notice) => (
    <UpdateRow key={notice.id} notice={notice} actions={actions} />
  ))
  // Named computers come last, so no other update seems to belong to one of them.
  const cliIndex = agentCliUpdateGroupsNamed(cliGroups) ? notices.length : notices[0]?.app ? 1 : 0
  sections.push(
    ...noticeRows.slice(0, cliIndex),
    <AgentCliUpdateList key="clis" groups={cliGroups} onUpdate={actions.onUpdateCli} />,
    ...noticeRows.slice(cliIndex)
  )
  return <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2.5 p-1">{sections}</div>
}
