import type React from 'react'
import { useMemo } from 'react'
import { ArrowRight } from 'lucide-react'
import { SettingsGroup } from '@/components/settings/section-layout/SettingsGroup'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DelayedLoadingStatus } from '@/components/ui/DelayedLoadingStatus'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type {
  QuiboOrgDirectory,
  QuiboOrgSummary
} from '../../../../shared/quibo/control-room-types'
import type { RuntimeClientTarget } from '../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import { computerDotClass } from './quibo-computer-connection'
import type { HealthRow } from './quibo-factory-health'
import { quiboOrgHosts } from './quibo-org-hosts'
import type { QuiboPipelineComputer } from './quibo-pipeline-computers'
import { QuiboComputerCosts } from './QuiboCostsTab'
import { QuiboNotionSetupSteps } from './QuiboNotionSetup'
import { QuiboComputerReadings } from './QuiboResourcePopover'
import { formatComputerName } from './QuiboTopBar'
import type { useQuiboOrgNotion } from './use-quibo-org-notion'
import type { QuiboShellState } from './use-quibo-shell-state'

type ReadyDirectory = Extract<QuiboOrgDirectory, { status: 'ready' }>

function PageLink({
  children,
  ...props
}: {
  onClick: () => void
  children: React.ReactNode
  'data-testid'?: string
}): React.JSX.Element {
  return (
    <Button type="button" variant="outline" size="sm" className="self-start" {...props}>
      {children}
      <ArrowRight />
    </Button>
  )
}

export function QuiboOrgIntegrationsPage({
  org,
  target,
  computerName,
  notion,
  keepsShared
}: {
  org: QuiboOrgSummary
  target: RuntimeClientTarget
  /** Where the connection is kept, when more than one computer is on screen. */
  computerName?: string
  notion: ReturnType<typeof useQuiboOrgNotion>
  keepsShared?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const { organisationId, status, checking } = notion
  return (
    <SettingsGroup
      title={t('quibo.shell.notion.setupTitle', 'Notion for {{organisation}}', {
        organisation: org.name
      })}
      description={
        computerName
          ? t(
              'quibo.shell.notion.setupDescriptionOn',
              'Other organisations keep their own connection. The token is stored encrypted on {{computer}}.',
              { computer: computerName }
            )
          : t(
              'quibo.shell.notion.setupDescription',
              'Other organisations keep their own connection. The token is stored encrypted on the computer that runs this organisation.'
            )
      }
    >
      {organisationId && status ? (
        <QuiboNotionSetupSteps
          key={organisationId}
          target={target}
          organisationId={organisationId}
          organisationName={org.name}
          status={status}
          keepsShared={keepsShared}
        />
      ) : checking ? (
        <DelayedLoadingStatus label={t('quibo.shell.engine.checking', 'Checking…')} />
      ) : (
        <p role="status" className="py-3 text-settings-detail text-muted-foreground">
          {t(
            'quibo.shell.orgPages.notionUnavailable',
            'This computer cannot keep a Notion connection per organisation. Update Quibo there to connect one.'
          )}
        </p>
      )}
    </SettingsGroup>
  )
}

function hostStatus({ reading, machine }: HealthRow, t: Translate): string {
  if (!reading) {
    return machine?.online
      ? t('quibo.shell.factoryHealth.online', 'Online')
      : machine?.neverConnected
        ? t('quibo.shell.computers.notConnectedYet', 'Not connected yet')
        : t('quibo.shell.computers.offline', 'Offline')
  }
  switch (reading.computer.connection) {
    case 'connected':
      return t('quibo.shell.factoryHealth.online', 'Online')
    case 'offline':
      return t('quibo.shell.computers.offline', 'Offline')
    case 'connecting':
      return t('quibo.shell.engine.checking', 'Checking…')
    case 'reconnecting':
      return t('quibo.shell.computers.reconnecting', 'Reconnecting…')
  }
}

function missingReadings({ reading, machine }: HealthRow, org: string, t: Translate): string {
  if (!reading && machine?.neverConnected) {
    return t(
      'quibo.shell.orgPages.hostNeverConnected',
      'Quibo on this computer has not connected to {{organisation}} itself. Add {{organisation}} there and it counts as online while Quibo is open.',
      { organisation: org }
    )
  }
  if (!reading) {
    return machine?.online
      ? t(
          'quibo.shell.orgPages.engineOnlyHost',
          'Only the engine knows this computer. Pair it to see its CPU and RAM.'
        )
      : t('quibo.shell.resources.offline', 'Offline, so its resources are unknown')
  }
  if (reading.healthChecking) {
    return t('quibo.shell.engine.checking', 'Checking…')
  }
  return reading.computer.connection === 'connected'
    ? t('quibo.shell.resources.unread', 'Could not read its resources')
    : t('quibo.shell.resources.offline', 'Offline, so its resources are unknown')
}

export function QuiboOrgRemoteHostsPage({
  org,
  state: { activeComputer, snapshot, fleet },
  onOpenRemoteHosts
}: {
  org: QuiboOrgSummary
  state: Pick<QuiboShellState, 'activeComputer' | 'snapshot' | 'fleet'>
  onOpenRemoteHosts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const { rows, checking, complete } = useMemo(
    () => quiboOrgHosts({ activeComputer, activeOrg: org, snapshot, fleet }),
    [activeComputer, org, snapshot, fleet]
  )
  return (
    <>
      {complete || checking ? null : (
        <p role="status" className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.orgPages.hostsUnread',
            'The computers that the engine knows could not be read, so some may be missing.'
          )}
        </p>
      )}
      <SettingsGroup>
        <ul>
          {rows.map((row) => (
            <li
              key={row.key}
              data-settings-row=""
              data-testid="quibo-org-host"
              className="flex flex-wrap gap-x-6 gap-y-2 py-3"
            >
              <div className="w-44 min-w-0 shrink-0">
                <div className="truncate text-sm font-medium" title={row.name}>
                  {formatComputerName(row.name)}
                </div>
                <div className="mt-0.5 flex items-center gap-1.5 text-xs text-muted-foreground">
                  <span
                    className={`size-2 shrink-0 rounded-full ${computerDotClass(
                      row.reading?.computer.connection ??
                        (row.machine?.online ? 'connected' : 'offline')
                    )}`}
                  />
                  {hostStatus(row, t)}
                </div>
              </div>
              <div className="flex min-w-0 flex-1 basis-64 flex-col items-start gap-1.5">
                {row.reading?.health ? (
                  <QuiboComputerReadings health={row.reading.health} />
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {missingReadings(row, org.name, t)}
                  </span>
                )}
              </div>
            </li>
          ))}
        </ul>
      </SettingsGroup>
      <PageLink onClick={onOpenRemoteHosts} data-testid="quibo-org-pair-host">
        {t('quibo.shell.orgPages.pairHost', 'Pair or manage remote hosts')}
      </PageLink>
    </>
  )
}

export function QuiboOrgBudgetsPage({
  org,
  computers,
  onOpenCosts
}: {
  org: QuiboOrgSummary
  computers: readonly QuiboPipelineComputer[]
  onOpenCosts: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const several = computers.length > 1
  return (
    <>
      <div className="space-y-1">
        <h3 className="text-settings-heading font-semibold">
          {t('quibo.shell.orgPages.usedThisWeek', 'Used this week')}
        </h3>
        <p className="text-xs text-muted-foreground">
          {t(
            'quibo.shell.costs.priceNote',
            'US dollars at API list prices, not what a subscription charges. Weeks start on Monday, UTC.'
          )}
        </p>
        {several ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'quibo.shell.costs.perComputer',
              'Each computer is shown on its own. Computers that share a database list the same sessions, so do not add them up.'
            )}
          </p>
        ) : null}
      </div>
      {computers.map((entry) => (
        <section
          key={entry.computer.id}
          aria-label={formatComputerName(entry.name)}
          className="flex flex-col gap-3"
        >
          {several ? (
            <h4 className="text-sm font-medium">{formatComputerName(entry.name)}</h4>
          ) : null}
          <QuiboComputerCosts
            entry={entry}
            orgName={org.name}
            period="this-week"
            refreshCount={0}
          />
        </section>
      ))}
      <PageLink onClick={onOpenCosts} data-testid="quibo-org-open-costs">
        {t('quibo.shell.orgPages.openCosts', 'Open Pipeline > Costs')}
      </PageLink>
    </>
  )
}

/** A workflow may use one step name twice. */
function withStepKeys<Step extends { name: string }>(steps: Step[]): { step: Step; key: string }[] {
  const uses = new Map<string, number>()
  return steps.map((step) => {
    const use = (uses.get(step.name) ?? 0) + 1
    uses.set(step.name, use)
    return { step, key: `${step.name} ${use}` }
  })
}

export function QuiboOrgWorkflowsPage({
  workflows
}: {
  workflows: NonNullable<ReadyDirectory['workflows']>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup>
      {workflows.length === 0 ? (
        <p role="status" className="py-3 text-settings-detail text-muted-foreground">
          {t('quibo.shell.orgPages.noWorkflows', 'The engine has no workflows.')}
        </p>
      ) : (
        <ul>
          {workflows.map(({ name, disabled, steps }) => (
            <li key={name} data-settings-row="" className="space-y-1.5 py-3">
              <div className="flex items-center gap-2 text-sm font-medium">
                <span className="wrap-anywhere">{name}</span>
                {disabled ? (
                  <Badge variant="outline">{t('quibo.shell.orgPages.workflowOff', 'Off')}</Badge>
                ) : null}
              </div>
              <ol className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
                {withStepKeys(steps).map(({ step, key }, index) => (
                  <li key={key} className="flex items-center gap-1.5">
                    {index > 0 ? <ArrowRight aria-hidden className="size-3 shrink-0" /> : null}
                    <span>
                      {step.name}
                      {step.needsApproval || step.kind === 'person'
                        ? ` ${t('quibo.shell.orgPages.stepNeedsPerson', '(a person decides)')}`
                        : null}
                    </span>
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ul>
      )}
    </SettingsGroup>
  )
}

export function QuiboOrgMembersPage({
  members
}: {
  members: NonNullable<ReadyDirectory['members']>
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <SettingsGroup>
      {members.length === 0 ? (
        <p role="status" className="py-3 text-settings-detail text-muted-foreground">
          {t('quibo.shell.orgPages.noMembers', 'The engine lists no members.')}
        </p>
      ) : (
        <ul>
          {members.map(({ id, name, role }) => (
            <li
              key={id}
              data-settings-row=""
              className="flex items-center justify-between gap-4 py-3"
            >
              <span className="min-w-0 text-sm font-medium wrap-anywhere">{name}</span>
              <span className="shrink-0 text-settings-detail text-muted-foreground">{role}</span>
            </li>
          ))}
        </ul>
      )}
    </SettingsGroup>
  )
}
