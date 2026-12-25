import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import { WslMovePreviewBody } from './WslMovePreviewBody'

const LONG_PATH =
  'C:\\Users\\dev\\workspaces\\acme_platform\\services\\billing_reconciliation_worker\\src\\invoice_export_ledger.ts'

const DIALOG_CONTENT_WIDTH = 464

export const longPathRefusal = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
  render: () => (
    <WslMovePreviewBody
      distro="Ubuntu"
      rows={[{ kind: 'repo', id: 'billing', name: 'billing' }]}
      selected={[{ kind: 'repo', id: 'billing' }]}
      counts={null}
      preview={{
        outcome: 'refused',
        code: 'wsl_move_export_incomplete',
        reasons: [
          `unsaved changes to ${LONG_PATH} in C:\\Users\\dev\\workspaces\\acme_platform\\services\\billing_reconciliation_worker: save or discard them`
        ]
      }}
      notMoving={[]}
      notMovingRefused={false}
      blockers={[]}
      onToggle={() => undefined}
      onSkip={() => undefined}
      onRecheck={() => undefined}
      onStart={() => undefined}
      onClose={() => undefined}
    />
  )
})
