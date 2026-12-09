import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { ManagedDataAccountsSection } from './ManagedDataAccountsSection'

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
  render: () => (
    <div className="settings-view-shell bg-background p-8">
      <ManagedDataAccountsSection provider="mistral-vibe" target={{ kind: 'local' }} />
    </div>
  )
})
