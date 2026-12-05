import { botAgentLabel } from '@/components/bots/bot-presentation'
import { botAutomationWhen } from '../../bots/bot-automation-when'
import { AutomationWontFireNote } from './AutomationWontFireNote'
import React from 'react'
import { Badge } from '@/components/ui/badge'
import { getAgentCatalog } from '@/lib/agent-catalog/agent-catalog'
import { AgentIcon } from '@/components/agent/icons/AgentIcon'
import type { Automation } from '../../../../../shared/automations/automation-definition'
import type { AutomationRun } from '../../../../../shared/automations/history/automation-run'
import { formatUiAutomationSchedule } from './automation-schedule-label'
import { formatUiNarrowDuration } from '@/i18n/relative-time-format'
import { AUTOMATION_EDITOR_SECTION_LABEL_CLASS } from '../automation-page-parts'
import { AutomationDetailNotices } from './AutomationDetailNotices'
import type { AutomationTargetAbsenceStatus } from '../authoring/automation-workspace-availability'
import { indexLatestAutomationRuns } from '../../../../../shared/automation-last-run'
import type { AutomationTargetAvailability } from '../hosts/automation-target-availability-types'
import type { AutomationHostCatalogEntry } from '../hosts/automation-host-catalog-types'
import { getAutomationHostDetailDisplay } from '../hosts/automation-host-detail-display'
import { getAutomationSourceDisplay } from './automation-source-display'
import { translate } from '@/i18n/i18n'
import { useIntlLocale, useTranslate, type Translate } from '@/i18n/use-translate'
import { AutomationPromptDisclosure } from './AutomationPromptDisclosure'
import { automationRunErrorText } from '../runs/automation-run-error-copy'
import { getAgentLabel } from '../authoring/automation-draft-model'
import { AutomationDetailHealth } from './AutomationDetailHealth'
import { AutomationRecentRunsRail } from './AutomationRecentRunsRail'
import { AutomationsPageTitle } from '../AutomationsPageFrame'
import type { AutomationActionNotice } from '../hosts/automation-row-action-dispatch'
import type { AutomationHostRecoveryAction } from '../hosts/automation-host-status-descriptors'

type AutomationDetailProps = {
  automation: Automation | null
  runs: AutomationRun[]
  projectName: string
  workspaceName: string
  projectDefaultBaseRef: string | null
  /** The catalog entry the selected row was listed from; absent for legacy unscoped rows. */
  hostEntry?: AutomationHostCatalogEntry | null
  hostLabelById?: ReadonlyMap<string, string>
  runNowAvailability: AutomationTargetAvailability | null
  /** Shared host-qualified absence status (confirmed-absent, loading, disconnected, failed, unknown). */
  targetAbsenceStatus?: AutomationTargetAbsenceStatus
  now: number
  /** Set when the history read failed; `runs` is then unknown, not empty. */
  runsNotice?: AutomationActionNotice | null
  onRecoverHistory?: (action: AutomationHostRecoveryAction) => void
  onOpenRun: (run: AutomationRun) => void
  onShowAllRuns: () => void
  onEdit?: (automation: Automation) => void
  /** Moves a row its host's Orca server now serves onto that server. */
  onMigrate?: (automation: Automation) => void
  isMigrating?: boolean
}

type DetailProperty = {
  key: string
  label: string
  value: React.ReactNode
  title?: string
  mono?: boolean
}

function DetailPropertySection({
  title,
  properties
}: {
  title: string
  properties: DetailProperty[]
}): React.JSX.Element {
  return (
    <section className="min-w-0 rounded-lg border border-border/60">
      <h3
        className={`border-b border-border/60 px-4 py-2.5 text-muted-foreground ${AUTOMATION_EDITOR_SECTION_LABEL_CLASS}`}
      >
        {title}
      </h3>
      <dl className="grid grid-cols-[minmax(6rem,auto)_minmax(0,1fr)] gap-x-6 gap-y-2.5 px-4 py-3 text-[13px]">
        {properties.map((property) => (
          <React.Fragment key={property.key}>
            <dt className="text-muted-foreground">{property.label}</dt>
            <dd
              className={`min-w-0 break-words ${property.mono ? 'font-mono text-xs leading-5' : ''}`}
              title={property.title}
            >
              {property.value}
            </dd>
          </React.Fragment>
        ))}
      </dl>
    </section>
  )
}

function formatGrace(minutes: number, t: Translate = translate): string {
  if (minutes <= 0) {
    return t('auto.components.automations.AutomationDetail.noGrace', 'No grace')
  }
  if (minutes < 60) {
    return t('auto.components.automations.AutomationDetail.graceMinutes', '{{count}} minutes', {
      count: minutes,
      defaultValue_one: '{{count}} minute'
    })
  }
  const hours = minutes / 60
  return t('auto.components.automations.AutomationDetail.graceHours', '{{count}} hours', {
    count: hours,
    defaultValue_one: '{{count}} hour'
  })
}

const NO_HISTORY_RECOVERY = (): void => {}

export function AutomationDetail({
  automation,
  runs,
  projectName,
  workspaceName,
  projectDefaultBaseRef,
  hostEntry,
  hostLabelById,
  runNowAvailability,
  targetAbsenceStatus,
  now,
  runsNotice = null,
  onRecoverHistory = NO_HISTORY_RECOVERY,
  onOpenRun,
  onShowAllRuns,
  onEdit,
  onMigrate,
  isMigrating
}: AutomationDetailProps): React.JSX.Element {
  const t = useTranslate()
  const intlLocale = useIntlLocale()
  if (!automation) {
    return (
      <div className="flex h-full items-center justify-center text-sm text-muted-foreground">
        {t(
          'auto.components.automations.AutomationDetail.221916d93c',
          'Create an automation to start scheduling agent work.'
        )}
      </div>
    )
  }
  const agentLabel = automation.bot
    ? botAgentLabel(automation.agentId)
    : (getAgentCatalog().find((agent) => agent.id === automation.agentId)?.label ??
      automation.agentId)
  const runLocationLabel =
    automation.workspaceMode === 'new_per_run'
      ? (automation.baseBranch ??
        projectDefaultBaseRef ??
        t('auto.components.automations.AutomationDetail.projectDefault', 'Project default'))
      : workspaceName
  const sourceDisplay = getAutomationSourceDisplay(automation.sourceContext, hostLabelById, t)
  const hostDisplay = getAutomationHostDetailDisplay({
    automation,
    entry: hostEntry,
    hostLabelById
  })
  const needsMigration = Boolean(hostEntry?.servedBy)
  const effectiveAbsenceStatus: AutomationTargetAbsenceStatus = needsMigration
    ? { kind: 'available' }
    : (targetAbsenceStatus ??
      (runNowAvailability?.canRunNow === false
        ? runNowAvailability.reason === 'missing-workspace'
          ? { kind: 'confirmed-absent', target: 'workspace' }
          : runNowAvailability.reason === 'missing-project'
            ? { kind: 'confirmed-absent', target: 'project' }
            : { kind: 'available' }
        : { kind: 'available' }))
  const missingTarget =
    effectiveAbsenceStatus.kind === 'confirmed-absent' ? effectiveAbsenceStatus.target : null
  const latestRun = indexLatestAutomationRuns(runs).get(automation.id)
  const latestRunError =
    latestRun?.status === 'dispatch_failed'
      ? automationRunErrorText(latestRun, getAgentLabel(automation.agentId))
      : null

  const scheduleLabel = formatUiAutomationSchedule(automation.rrule, t, intlLocale)
  const statusLabel = !automation.enabled
    ? t('auto.components.automations.enablement.paused', 'Paused')
    : needsMigration
      ? t('auto.components.automations.AutomationDetail.needsMigration', 'Needs migration')
      : missingTarget === 'workspace'
        ? t('auto.components.automations.AutomationDetail.needsWorkspace', 'Needs workspace')
        : missingTarget === 'project'
          ? t('auto.components.automations.AutomationDetail.needsProject', 'Needs project')
          : t('auto.components.automations.AutomationDetail.active', 'Active')
  const metaParts = [
    { key: 'schedule', value: automation.bot ? botAutomationWhen(automation) : scheduleLabel },
    { key: 'project', value: projectName },
    { key: 'host', value: hostDisplay.label }
  ].filter((part) => Boolean(part.value))

  const scheduleProperties: DetailProperty[] = [
    {
      key: 'schedule',
      label: t('auto.components.automations.AutomationDetail.repeats', 'Repeats'),
      value: automation.bot ? botAutomationWhen(automation) : scheduleLabel
    },
    {
      key: 'grace',
      label: t('auto.components.automations.AutomationDetail.missedRunGrace', 'Missed-run grace'),
      value: formatGrace(automation.missedRunGraceMinutes, t)
    },
    {
      key: 'precheck',
      label: t('auto.components.automations.AutomationDetail.e353ab9516', 'Precheck'),
      value: automation.precheck
        ? t(
            'auto.components.automations.AutomationDetail.precheckEnabled',
            'Enabled, {{timeout}}',
            {
              timeout: formatUiNarrowDuration(
                automation.precheck.timeoutSeconds,
                'second',
                intlLocale
              )
            }
          )
        : t('auto.components.automations.AutomationDetail.precheckNone', 'None'),
      title: automation.precheck?.command
    }
  ]

  const executionProperties: DetailProperty[] = [
    {
      key: 'agent',
      label: t('auto.components.automations.AutomationDetail.2df8970cd5', 'Agent'),
      value: (
        <span className="flex min-w-0 items-center gap-2">
          <AgentIcon agent={automation.agentId} size={14} />
          <span className="truncate">{agentLabel}</span>
        </span>
      )
    },
    {
      key: 'host',
      label: t('auto.components.automations.AutomationDetail.host', 'Host'),
      value: hostDisplay.label,
      title: hostDisplay.title
    },
    {
      key: 'location',
      label:
        automation.workspaceMode === 'new_per_run'
          ? t('auto.components.automations.AutomationDetail.2f8baf5360', 'Create from')
          : t('auto.components.automations.AutomationDetail.5405a09b1f', 'Run location'),
      value:
        missingTarget === 'workspace' && automation.workspaceMode === 'existing' ? (
          <span className="text-status-warning-text">{runLocationLabel}</span>
        ) : (
          runLocationLabel
        ),
      mono: automation.workspaceMode === 'new_per_run'
    },
    {
      key: 'session',
      label: t('auto.components.automations.AutomationDetail.15ea446b93', 'Session'),
      value: automation.reuseSession
        ? t('auto.components.automations.AutomationDetail.reuseLiveSession', 'Reuse live session')
        : t('auto.components.automations.AutomationDetail.freshEachRun', 'Fresh each run')
    },
    ...(sourceDisplay
      ? [
          {
            key: 'source',
            label: t('auto.components.automations.AutomationDetail.29baf8f4c2', 'Source'),
            value: sourceDisplay.label,
            title: sourceDisplay.title
          }
        ]
      : []),
    ...(automation.createdBy
      ? [
          {
            key: 'createdBy',
            label: t('auto.components.automations.AutomationDetail.createdBy', 'Created by'),
            value: (
              <span className="flex min-w-0 flex-col">
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="truncate">{automation.createdBy.name}</span>
                  <span className="truncate font-mono text-xs text-muted-foreground">
                    {automation.createdBy.pluginKey}
                  </span>
                </span>
                {automation.createdBy.endedAt ? (
                  <span className="text-xs text-muted-foreground">
                    {t(
                      'auto.components.automations.AutomationDetail.createdByEnded',
                      'Plugin removed or disabled; it must ask before changing this automation'
                    )}
                  </span>
                ) : null}
              </span>
            ),
            title: t(
              'auto.components.automations.AutomationDetail.createdByPluginTitle',
              'Plugin {{plugin}}',
              { plugin: automation.createdBy.pluginKey }
            )
          }
        ]
      : []),
    ...(automation.extraAgentArgs
      ? [
          {
            key: 'extraArgs',
            label: t('auto.components.automations.extraAgentArgs.detailLabel', 'Extra arguments'),
            value: automation.extraAgentArgs,
            title: automation.extraAgentArgs,
            mono: true
          }
        ]
      : [])
  ]

  return (
    <div className="flex w-full flex-col gap-5 pt-5">
      <header className="min-w-0">
        <div className="flex min-w-0 items-center gap-2.5">
          <AutomationsPageTitle title={automation.name}>{automation.name}</AutomationsPageTitle>
          <Badge variant={automation.enabled ? 'secondary' : 'outline'} className="shrink-0">
            {automation.enabled && !needsMigration && !missingTarget ? (
              <span className="size-1.5 rounded-full bg-status-success" aria-hidden="true" />
            ) : null}
            {statusLabel}
          </Badge>
        </div>
        <p className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-muted-foreground">
          {metaParts.map((part, index) => (
            <React.Fragment key={part.key}>
              {index > 0 ? <span aria-hidden="true">·</span> : null}
              <span className="min-w-0 truncate">{part.value}</span>
            </React.Fragment>
          ))}
        </p>
      </header>

      {automation.bot ? <AutomationWontFireNote automation={automation} /> : null}
      <AutomationDetailNotices
        automation={automation}
        hostEntry={hostEntry}
        needsMigration={needsMigration}
        targetAbsenceStatus={effectiveAbsenceStatus}
        runNowAvailability={runNowAvailability}
        latestRunError={latestRunError}
        isMigrating={isMigrating}
        onEdit={onEdit}
        onMigrate={onMigrate}
      />

      <AutomationDetailHealth
        automation={automation}
        runs={runs}
        runsUnavailable={Boolean(runsNotice)}
        latestRun={latestRun}
        now={now}
        onOpenRun={onOpenRun}
      />

      {/* Why: the rail comes first so it sits above the settings when the column is narrow. */}
      <div className="@container">
        <div className="grid grid-cols-1 gap-5 @4xl:grid-cols-[minmax(0,1fr)_18.75rem]">
          <AutomationRecentRunsRail
            className="self-start @4xl:col-start-2 @4xl:row-start-1"
            runs={runs}
            notice={runsNotice}
            onRecoverHistory={onRecoverHistory}
            onOpenRun={onOpenRun}
            onShowAllRuns={onShowAllRuns}
          />
          <div className="@container flex min-w-0 flex-col gap-5 @4xl:col-start-1 @4xl:row-start-1">
            <AutomationPromptDisclosure
              key={`${automation.id}:${automation.prompt}`}
              prompt={automation.prompt}
            />
            <div className="grid grid-cols-1 gap-4 @xl:grid-cols-2">
              <DetailPropertySection
                title={t('auto.components.automations.AutomationDetail.18763ded26', 'Schedule')}
                properties={scheduleProperties}
              />
              <DetailPropertySection
                title={t('auto.components.automations.AutomationDetail.execution', 'Execution')}
                properties={executionProperties}
              />
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
