import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { UntitledFileRenameDialog } from './UntitledFileRenameDialog'

const WORKTREE = '/home/dev/workspaces/acme_platform'
const LONG_DIR = `${WORKTREE}/services/billing_reconciliation_worker/packages/ledger_snapshots/fixtures/2024_q3_exports`

// A filesystem error quoting the destination folder wraps inside the narrow dialog.
export const longPathRenameError = defineFixture({
  width: 560,
  render: () => (
    <UntitledFileRenameDialog
      open
      currentName="untitled-1.md"
      worktreePath={WORKTREE}
      externalError={`EACCES: permission denied, mkdir '${LONG_DIR}'`}
      onClose={() => {}}
      onConfirm={() => {}}
    />
  )
})
