import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { WslDriveProjectBlockers } from './WslDriveProjectBlockers'

// Sidebar ask card is ~280px. A worktree path with no spaces overflows without wrap-anywhere.
const LONG_WORKTREE =
  'C:\\Users\\alex\\src\\acme_platform\\services\\billing_reconciliation_worker\\packages\\ledger_snapshots\\worktrees\\feature_invoice_export'

export const longWorktreePath = defineFixture({
  width: 280,
  store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
  render: () => (
    <WslDriveProjectBlockers
      blockers={[
        {
          kind: 'wsl-authored-worktrees',
          repoId: 'billing',
          paths: [LONG_WORKTREE]
        }
      ]}
      onRepair={async () => {}}
    />
  )
})
