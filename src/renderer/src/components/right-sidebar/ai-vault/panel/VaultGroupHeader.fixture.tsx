import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { aiVaultSessionAt } from '../../../../../../shared/ai-vault/session-display/ai-vault-session-test-fixture'
import { VaultGroupHeader } from './AiVaultPanelControls'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/services/billing_reconciliation_worker/packages/api'

const noop = (): void => {}

export const multiHostHeaders = defineFixture({
  width: 320,
  render: () => (
    <div className="bg-sidebar">
      <VaultGroupHeader
        group={{
          key: 'host:local',
          label: 'Local Mac',
          sessions: [],
          sessionCount: 3,
          isHostHeader: true
        }}
        collapsed={false}
        onToggle={noop}
      />
      <VaultGroupHeader
        group={{
          key: `local::folder:${LONG_PATH}`,
          label: LONG_PATH,
          sessions: [aiVaultSessionAt(LONG_PATH), aiVaultSessionAt(LONG_PATH)]
        }}
        collapsed={false}
        onToggle={noop}
      />
      <VaultGroupHeader
        group={{
          key: 'host:runtime:devbox',
          label: 'devbox',
          sessions: [],
          sessionCount: 4,
          isHostHeader: true
        }}
        collapsed
        onToggle={noop}
      />
    </div>
  )
})
