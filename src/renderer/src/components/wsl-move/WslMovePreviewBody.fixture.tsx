import { getDefaultSettings } from '../../../../shared/orca-profiles/constants'
import { defineFixture } from '../../component-fixtures/component-fixture'
import type { WslMovePreview } from '../../../../shared/wsl-move/wsl-move-driver-types'
import { WslMovePreviewBody, wslMoveNotMovingLines } from './WslMovePreviewBody'

const LONG_PATH =
  'C:\\Users\\dev\\workspaces\\acme_platform\\services\\billing_reconciliation_worker\\src\\invoice_export_ledger.ts'

const DIALOG_CONTENT_WIDTH = 464

const PREVIEW_LEAVING_TWO: WslMovePreview = {
  outcome: 'ready',
  distro: 'Ubuntu',
  repoIds: ['billing'],
  folderWorkspaceIds: [],
  changed: [],
  heldByHost: [],
  refused: [
    {
      kind: 'repo',
      id: 'storefront',
      reason: 'saved-state-blocked',
      details: [
        "1 automations can't move with this project yet.",
        "The host won't show which of its workspaces are nested with those in billing"
      ]
    },
    { kind: 'folder-workspace', id: 'notes', reason: 'saved-state-blocked' }
  ],
  blockers: []
}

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

export const projectsLeftForSavedState = defineFixture({
  width: DIALOG_CONTENT_WIDTH,
  store: { settings: { ...getDefaultSettings('/tmp'), uiLanguage: 'en' } },
  render: () => (
    <WslMovePreviewBody
      distro="Ubuntu"
      rows={[{ kind: 'repo', id: 'billing', name: 'billing' }]}
      selected={[{ kind: 'repo', id: 'billing' }]}
      counts={{ projects: 1, workspaces: 2, terminals: 3, chats: 1 }}
      preview={PREVIEW_LEAVING_TWO}
      notMoving={wslMoveNotMovingLines(PREVIEW_LEAVING_TWO, (ref) => ref.id, 'Ubuntu')}
      notMovingRefused
      blockers={[]}
      onToggle={() => undefined}
      onSkip={() => undefined}
      onRecheck={() => undefined}
      onStart={() => undefined}
      onClose={() => undefined}
    />
  )
})
