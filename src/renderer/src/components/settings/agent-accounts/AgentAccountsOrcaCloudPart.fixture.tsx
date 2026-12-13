// Orca Cloud's sign-ins as a part of Settings › Agent accounts (they were their own page in the
// Orca Cloud group). settings/agent-accounts/AgentAccountsOrcaCloudPart:<state>.
import { defineFixture } from '../../../component-fixtures/component-fixture'
import type { OrcaCloudAgentAccountsLoad } from '@/lib/orca-cloud/orca-cloud-agent-accounts-store'
import type { OrcaCloudAgentsStatus } from '../../../../../shared/orca-cloud-agents/orca-cloud-agents-wire'
import { AgentAccountsJumpRow } from '../accounts/AgentAccountsJumpRow'
import { AgentAccountsSubsection } from '../accounts/AgentAccountsSubsection'
import { SettingsSection } from '../section-layout/SettingsSection'
import { OrcaCloudAccountsDescription } from './OrcaCloudAccountsDescription'
import { OrcaCloudAccountsView, type OrcaCloudAccountsActions } from './OrcaCloudAccounts'

const NOW = Date.UTC(2026, 10, 10, 18, 0, 0)
const YEAR = 365 * 24 * 60 * 60 * 1000
const noop = (): void => {}
const ACTIONS: OrcaCloudAccountsActions = {
  start: noop,
  cancel: noop,
  reopen: noop,
  usePaste: noop,
  submitSetupCode: noop,
  pasteToken: async () => null,
  remove: async () => null,
  setSource: async () => null,
  copyCode: noop,
  retryLoad: noop
}
const STATUS: OrcaCloudAgentsStatus = {
  credentials: {
    claude: { state: 'none' },
    codex: { state: 'none' },
    providerEnabled: { claude: true, codex: true }
  },
  sources: { defaults: {}, coveredByKey: { claude: false, codex: false } }
}
const READY: OrcaCloudAgentAccountsLoad = { kind: 'ready', status: STATUS }

const ROWS = {
  claude: {
    kind: 'active',
    label: 'Claude subscription',
    expiresAt: NOW + YEAR,
    expiring: false,
    source: 'sign-in',
    keyKind: null,
    covered: false
  },
  codex: { kind: 'notSetUp', keyKind: null }
} as const

/** Settings › Agent accounts in an Orca Cloud build: This computer, then the Orca Cloud part. */
export const agentAccountsOrcaCloudPart = defineFixture({
  width: 860,
  render: () => (
    <div className="bg-background px-8 py-6">
      <SettingsSection
        id="accounts"
        title="Agent accounts"
        description="Sign-ins, account switching and usage for your agents."
        forceVisible
      >
        <AgentAccountsJumpRow
          links={[
            { id: 'accounts-this-host', title: 'This computer' },
            { id: 'accounts-hosts', title: 'Hosts' },
            { id: 'accounts-orca-cloud', title: 'Orca Cloud' }
          ]}
        />
        <AgentAccountsSubsection
          id="accounts-this-host"
          title="This computer"
          description="Optional. Orca works with your existing provider logins; add accounts only if you want Orca to help switch between them."
        >
          <div className="h-24 rounded-xl border border-dashed border-border/60" />
        </AgentAccountsSubsection>
        <AgentAccountsSubsection
          id="accounts-orca-cloud"
          title="Orca Cloud"
          description={<OrcaCloudAccountsDescription />}
        >
          <OrcaCloudAccountsView load={READY} rows={ROWS} actions={ACTIONS} now={NOW} hideHeader />
        </AgentAccountsSubsection>
      </SettingsSection>
    </div>
  )
})
