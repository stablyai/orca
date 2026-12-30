import type { TerminalConfigImportPreview } from '../../../../../../shared/terminal/appearance/terminal-config-import-preview'
import { defineFixture } from '../../../../component-fixtures/component-fixture'
import { TerminalConfigImportModal } from './TerminalConfigImportModal'

const LONG_PATH =
  '/home/dev/workspaces/acme_platform/dotfiles/terminal_profiles/billing_reconciliation_worker/ghostty_shared_config/config_2024_q3'

const unreadableConfig: TerminalConfigImportPreview = {
  found: false,
  diff: {},
  unsupportedKeys: [],
  error: `Could not read config: EACCES: permission denied, open '${LONG_PATH}'`
}

// A read error for a picked config file wraps inside the narrow dialog.
export const longPathReadError = defineFixture({
  width: 560,
  render: () => (
    <TerminalConfigImportModal
      format="ghostty"
      open
      onOpenChange={() => {}}
      preview={unreadableConfig}
      loading={false}
      onApply={() => {}}
      onChooseFile={() => {}}
    />
  )
})
