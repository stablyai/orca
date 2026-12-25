import { defineFixture } from '@/component-fixtures/component-fixture'
import { setRendererUiLanguage } from '@/i18n/i18n'
import type { AgentProviderReadiness } from './agent-readiness'
import { AgentStatusPanel } from './AgentStatusPanel'

const providers: AgentProviderReadiness[] = [
  {
    provider: 'claude',
    installed: true,
    linkedAccountCount: 1,
    state: 'ready',
    reason: 'ready',
    activeAccount: {
      id: 'demo',
      label: 'Demo Claude account',
      active: true,
      state: 'ready',
      reason: 'ready',
      checkedAt: null
    },
    accounts: [
      {
        id: 'demo',
        label: 'Demo Claude account',
        active: true,
        state: 'ready',
        reason: 'ready',
        checkedAt: null
      }
    ]
  },
  {
    provider: 'codex',
    installed: true,
    linkedAccountCount: 1,
    state: 'degraded',
    reason: 'network',
    activeAccount: {
      id: 'demo',
      label: 'Demo Codex account',
      active: true,
      state: 'degraded',
      reason: 'network',
      checkedAt: null
    },
    accounts: [
      {
        id: 'demo',
        label: 'Demo Codex account',
        active: true,
        state: 'degraded',
        reason: 'network',
        checkedAt: null
      }
    ]
  }
]

export const detailed = defineFixture({
  width: 360,
  interact: () => setRendererUiLanguage('en'),
  store: {
    agentCliUpdates: new Map([
      [
        '',
        {
          updates: [
            {
              agent: 'claude',
              installedVersion: '2.1.250',
              latestVersion: '2.1.327',
              command: 'claude update',
              runnable: true
            }
          ],
          runs: {}
        }
      ]
    ])
  },
  render: () => (
    <AgentStatusPanel
      providers={providers}
      healthSnapshots={[
        {
          provider: 'claude',
          cliStatus: 'available',
          version: '2.1.250',
          health: 'unknown',
          checks: [{ id: 'cli', status: 'ok' }]
        },
        {
          provider: 'codex',
          cliStatus: 'available',
          version: '0.150.1',
          health: 'degraded',
          checks: [{ id: 'websocket', status: 'warning' }]
        }
      ]}
      healthPendingProviders={{}}
      mode="verbose"
      ownerLabel="This device"
      loadError={false}
      onModeChange={() => {}}
      onCheckAgent={() => {}}
      onManageAccounts={() => {}}
      updateTarget={{ kind: 'local' }}
    />
  )
})
