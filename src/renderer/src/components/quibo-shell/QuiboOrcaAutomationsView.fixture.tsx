import type { ComponentProps } from 'react'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { QuiboOrcaAutomationsView } from './QuiboOrcaAutomationsView'

type ViewProps = ComponentProps<typeof QuiboOrcaAutomationsView>

const quota: ViewProps['quota'] = {
  orgId: 'acme',
  profileId: 'acme-active',
  activeAccountId: 'acme-main',
  weeklyUsedPct: 42,
  chorePauseWeeklyPct: 70,
  ownerAlertWeeklyPct: 85,
  hardStopWeeklyPct: 95,
  autoSwitchEnabled: true
}

const bot = { orgId: 'acme', profileId: 'acme-active' }
const automation = { orgId: 'acme', enabled: true, dryRun: false }

export const active = defineFixture({
  width: 720,
  render: () => (
    <QuiboOrcaAutomationsView
      orgId="acme"
      orgLabel="Acme & Co"
      runtimeMode="active"
      quota={quota}
      bots={[
        {
          ...bot,
          id: 'b1',
          name: 'Triage <bot>',
          status: 'running',
          soulSummary: 'Sorts new tickets',
          orcaCloudSignedIn: false
        },
        {
          ...bot,
          id: 'b2',
          name: 'Release bot',
          status: 'paused',
          soulSummary: 'Prepares releases',
          orcaCloudSignedIn: true
        },
        {
          ...bot,
          id: 'b3',
          name: 'Docs bot',
          status: 'idle',
          soulSummary: 'Drafts release notes',
          orcaCloudSignedIn: false
        },
        {
          ...bot,
          id: 'b4',
          name: 'Metrics bot',
          status: 'error',
          soulSummary: 'Collects weekly numbers',
          orcaCloudSignedIn: false
        }
      ]}
      automations={[
        {
          ...automation,
          id: 'a1',
          name: 'Nightly checks',
          source: 'schedule',
          lastRunStatus: 'dispatched'
        },
        {
          ...automation,
          id: 'a2',
          name: 'PR review',
          source: 'github',
          dryRun: true,
          lastRunStatus: 'dry-run'
        },
        {
          ...automation,
          id: 'a3',
          name: 'Board sync',
          source: 'notion',
          enabled: false,
          lastRunStatus: 'never'
        },
        {
          ...automation,
          id: 'a4',
          name: 'Deploy notice',
          source: 'webhook',
          lastRunStatus: 'blocked-quota'
        }
      ]}
      onRunAutomation={() => {}}
    />
  )
})

export const watchOnlyEmpty = defineFixture({
  width: 720,
  render: () => (
    <QuiboOrcaAutomationsView
      orgId="acme"
      orgLabel="Acme & Co"
      runtimeMode="watch-only"
      quota={{ ...quota, autoSwitchEnabled: false }}
      bots={[]}
      automations={[]}
    />
  )
})
