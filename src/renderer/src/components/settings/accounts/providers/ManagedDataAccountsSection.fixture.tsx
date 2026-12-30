import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { useManagedDataAccounts } from '../use-managed-data-accounts'
import { ManagedDataAccountsSection } from './ManagedDataAccountsSection'

function VibeProfiles(): React.JSX.Element {
  const data = useManagedDataAccounts(LOCAL)
  return (
    <div className="settings-view-shell bg-background p-8">
      <ManagedDataAccountsSection provider="mistral-vibe" target={LOCAL} data={data} />
    </div>
  )
}

export const mistralVibe = defineFixture({
  width: 720,
  setup: () => {
    window.api.runtime.call = async () => ({
      id: 'mistral-vibe-accounts',
      ok: true,
      _meta: { runtimeId: 'fixture' },
      result: { 'mistral-vibe': { accounts: [], activeAccountId: null } }
    })
  },
  render: () => <VibeProfiles />
})

const profiles = (labels: string[]) => ({
  accounts: labels.map((label, index) => ({
    id: `${label.toLowerCase().replace(/\s+/g, '-')}`,
    label,
    integrations: index === 0 ? ['Terminal'] : [],
    createdAt: 1
  })),
  activeAccountId: 'work-profile'
})

const LOCAL = { kind: 'local' } as const

const snapshot = {
  opencode: profiles(['Work profile', 'Weekend backup']),
  devin: { ...profiles(['Work profile', 'Side projects']), activeAccountId: null }
}

const paused = {
  isPaused: (_provider: string, id: string) => id === 'weekend-backup' || id === 'side-projects',
  toggle: () => {}
}

function Profiles(): React.JSX.Element {
  const data = useManagedDataAccounts(LOCAL)
  return (
    <div className="space-y-6 bg-background p-6">
      {(['opencode', 'devin'] as const).map((provider) => (
        <ManagedDataAccountsSection
          key={provider}
          provider={provider}
          target={LOCAL}
          data={data}
          pausedAccounts={paused}
        />
      ))}
    </div>
  )
}

export const pausedProfiles = defineFixture({
  width: 720,
  setup: () => {
    window.api.runtime.call = async ({ method }) =>
      method === 'accounts.listData'
        ? { id: 'fixture', ok: true, result: snapshot, _meta: { runtimeId: 'local' } }
        : { id: 'fixture', ok: true, result: {}, _meta: { runtimeId: 'local' } }
  },
  render: () => <Profiles />
})
