import type { ReactElement } from 'react'
import { Trans } from 'react-i18next'
import { Badge } from '@/components/ui/badge'
import { i18n } from '@/i18n/i18n'
import { useTranslate } from '@/i18n/use-translate'
import {
  filterByOrg,
  getQuotaSeverity,
  type OrcaAutomationSummary,
  type OrcaBotSummary,
  type OrgQuotaSummary
} from './orca-view-model'
import {
  getOrcaStatusBadgeVariant,
  getOrcaStatusLabel,
  getOrcaTriggerLabel
} from './orca-status-labels'

export type QuiboOrcaAutomationsViewProps = {
  readonly orgId: string
  readonly orgLabel: string
  readonly runtimeMode: 'active' | 'watch-only'
  readonly bots: readonly OrcaBotSummary[]
  readonly automations: readonly OrcaAutomationSummary[]
  readonly quota: OrgQuotaSummary
  readonly onRunAutomation?: (automationId: string) => void
}

function OrcaStatusBadge({ status }: { readonly status: string }): ReactElement {
  const t = useTranslate()
  return <Badge variant={getOrcaStatusBadgeVariant(status)}>{getOrcaStatusLabel(status, t)}</Badge>
}

export function QuiboOrcaAutomationsView(props: QuiboOrcaAutomationsViewProps): ReactElement {
  const t = useTranslate()
  const orgBots = filterByOrg(props.bots, props.orgId)
  const orgAutomations = filterByOrg(props.automations, props.orgId)
  const severity = getQuotaSeverity(props.quota)

  return (
    <section
      aria-label={t('quibo.shell.orca.label', 'Orca bots and automations for {{org}}', {
        org: props.orgLabel
      })}
      data-org-id={props.orgId}
      data-runtime-mode={props.runtimeMode}
    >
      <header>
        <div>
          <h2>
            {t('quibo.shell.orca.title', '{{org}} · Orca Bots & Automations', {
              org: props.orgLabel
            })}
          </h2>
          <p>
            <Trans
              i18n={i18n}
              defaults={t(
                'quibo.shell.orca.profileSummary',
                'Profile: <code>{{profile}}</code> · Zero Orca Cloud enforced · Mode: <strong>{{mode}}</strong>'
              )}
              values={{
                profile: props.quota.profileId,
                mode:
                  props.runtimeMode === 'watch-only'
                    ? t('quibo.shell.orca.modeWatchOnly', 'WATCH-ONLY (DRY-RUN)')
                    : t('quibo.shell.orca.modeActive', 'ACTIVE')
              }}
              components={{ code: <code />, strong: <strong /> }}
            />
          </p>
        </div>
      </header>

      <div data-quota-severity={severity}>
        <h3>
          {t('quibo.shell.orca.quotaTitle', 'Claude Quota ({{account}})', {
            account: props.quota.activeAccountId
          })}
        </h3>
        <p>
          <Trans
            i18n={i18n}
            defaults={
              props.quota.autoSwitchEnabled
                ? t(
                    'quibo.shell.orca.quotaUsageAutoSwitchOn',
                    'Weekly usage: <strong>{{used}}%</strong> (chores pause at {{chorePause}}%, owner alert at {{ownerAlert}}%, auto-switch on)'
                  )
                : t(
                    'quibo.shell.orca.quotaUsageAutoSwitchOff',
                    'Weekly usage: <strong>{{used}}%</strong> (chores pause at {{chorePause}}%, owner alert at {{ownerAlert}}%, auto-switch off)'
                  )
            }
            values={{
              used: props.quota.weeklyUsedPct,
              chorePause: props.quota.chorePauseWeeklyPct,
              ownerAlert: props.quota.ownerAlertWeeklyPct
            }}
            components={{ strong: <strong /> }}
          />
        </p>
      </div>

      <div>
        <h3>
          {t('quibo.shell.orca.botsTitle', 'Orca Bots ({{value}})', { value: orgBots.length })}
        </h3>
        {orgBots.length === 0 ? (
          <p>{t('quibo.shell.orca.noBots', 'No bots registered for this organization.')}</p>
        ) : (
          <ul>
            {orgBots.map((bot) => (
              <li key={bot.id}>
                <strong>{bot.name}</strong> <OrcaStatusBadge status={bot.status} /> —{' '}
                {bot.soulSummary}{' '}
                <span>
                  {bot.orcaCloudSignedIn
                    ? t('quibo.shell.orca.botBlocked', '[BLOCKED: Orca Cloud]')
                    : t('quibo.shell.orca.botLocalOnly', '[Local only]')}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3>
          {t('quibo.shell.orca.automationsTitle', 'Per-Org Automations ({{value}})', {
            value: orgAutomations.length
          })}
        </h3>
        {orgAutomations.length === 0 ? (
          <p>
            {t(
              'quibo.shell.orca.noAutomations',
              'No automations configured for this organization.'
            )}
          </p>
        ) : (
          <ul>
            {orgAutomations.map((rule) => (
              <li key={rule.id}>
                <strong>{rule.name}</strong> [{getOrcaTriggerLabel(rule.source, t)}] ·{' '}
                <Trans
                  i18n={i18n}
                  defaults={t(
                    'quibo.shell.orca.automationState',
                    '{{state}} · last: <lastRun></lastRun>'
                  )}
                  values={{
                    state: rule.dryRun
                      ? t('quibo.shell.orca.stateDryRun', 'DRY-RUN')
                      : rule.enabled
                        ? t('quibo.shell.orca.stateEnabled', 'ENABLED')
                        : t('quibo.shell.orca.statePaused', 'PAUSED')
                  }}
                  components={{ lastRun: <OrcaStatusBadge status={rule.lastRunStatus} /> }}
                />{' '}
                {props.onRunAutomation ? (
                  <button
                    type="button"
                    disabled={rule.dryRun || !rule.enabled}
                    onClick={() => props.onRunAutomation?.(rule.id)}
                  >
                    {t('quibo.shell.orca.runNow', 'Run now')}
                  </button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
