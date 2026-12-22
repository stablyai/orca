import type { ReactElement } from 'react'
import {
  filterByOrg,
  getQuotaSeverity,
  type OrcaAutomationSummary,
  type OrcaBotSummary,
  type OrgQuotaSummary
} from './orca-view-model'

export type QuiboOrcaAutomationsViewProps = {
  readonly orgId: string
  readonly orgLabel: string
  readonly runtimeMode: 'active' | 'watch-only'
  readonly bots: readonly OrcaBotSummary[]
  readonly automations: readonly OrcaAutomationSummary[]
  readonly quota: OrgQuotaSummary
  readonly onRunAutomation?: (automationId: string) => void
}

export function QuiboOrcaAutomationsView(props: QuiboOrcaAutomationsViewProps): ReactElement {
  const orgBots = filterByOrg(props.bots, props.orgId)
  const orgAutomations = filterByOrg(props.automations, props.orgId)
  const severity = getQuotaSeverity(props.quota)

  return (
    <section
      aria-label={`Orca bots and automations for ${props.orgLabel}`}
      data-org-id={props.orgId}
      data-runtime-mode={props.runtimeMode}
    >
      <header>
        <div>
          <h2>{props.orgLabel} · Orca Bots &amp; Automations</h2>
          <p>
            Profile: <code>{props.quota.profileId}</code> · Zero Orca Cloud enforced · Mode:{' '}
            <strong>
              {props.runtimeMode === 'watch-only' ? 'WATCH-ONLY (DRY-RUN)' : 'ACTIVE'}
            </strong>
          </p>
        </div>
      </header>

      <div data-quota-severity={severity}>
        <h3>Claude Quota ({props.quota.activeAccountId})</h3>
        <p>
          Weekly usage: <strong>{props.quota.weeklyUsedPct}%</strong> (chores pause at{' '}
          {props.quota.chorePauseWeeklyPct}%, owner alert at {props.quota.ownerAlertWeeklyPct}%,
          auto-switch {props.quota.autoSwitchEnabled ? 'on' : 'off'})
        </p>
      </div>

      <div>
        <h3>Orca Bots ({orgBots.length})</h3>
        {orgBots.length === 0 ? (
          <p>No bots registered for this organization.</p>
        ) : (
          <ul>
            {orgBots.map((bot) => (
              <li key={bot.id}>
                <strong>{bot.name}</strong> ({bot.status}) — {bot.soulSummary}{' '}
                <span>{bot.orcaCloudSignedIn ? '[BLOCKED: Orca Cloud]' : '[Local only]'}</span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div>
        <h3>Per-Org Automations ({orgAutomations.length})</h3>
        {orgAutomations.length === 0 ? (
          <p>No automations configured for this organization.</p>
        ) : (
          <ul>
            {orgAutomations.map((rule) => (
              <li key={rule.id}>
                <strong>{rule.name}</strong> [{rule.source}] ·{' '}
                {rule.dryRun ? 'DRY-RUN' : rule.enabled ? 'ENABLED' : 'PAUSED'} · last:{' '}
                {rule.lastRunStatus}
                {props.onRunAutomation ? (
                  <button
                    type="button"
                    disabled={rule.dryRun || !rule.enabled}
                    onClick={() => props.onRunAutomation?.(rule.id)}
                  >
                    Run now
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
