import { KEPT_CLAUDE_CREATE } from '#shared/terminal/pty/lifecycle/pane-attach-only-view'
import { manualAccountMovesEnabled } from '../agent-session/launch/structured-agent-account-route'
import { IMESSAGE_HOST_CAPABILITY } from '../../../shared/connector-imessage-contract'
import { imessageConnectorOn } from '../../imessage/imessage-switch'
import type { RuntimeCapability } from '../../../shared/remote-runtime/protocol/protocol-version'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import {
  LAYOUT_AUTOMATIC_RESTORE_CAPABILITY,
  LAYOUT_DRAWN_GROUP_RATIOS_CAPABILITY,
  LAYOUT_EMPTY_GROUPS_CAPABILITY,
  LAYOUT_INTENTS_RUNTIME_CAPABILITY,
  LAYOUT_MOVE_PANE_TO_TAB_CAPABILITY,
  LAYOUT_MOVE_TAB_TO_WORKSPACE_CAPABILITY,
  LAYOUT_REMOTE_CLIENT_CAPABILITY,
  LAYOUT_REOPEN_HELD_PANES_CAPABILITY
} from '../../../shared/workspace-layout/published-layout/layout-intents-capability'
import { WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY } from '../../../shared/worktree/metadata/workspace-unread-raise-capability'

export function darkSwitchRuntimeCapabilities(): RuntimeCapability[] {
  const capabilities: RuntimeCapability[] = [
    LAYOUT_AUTOMATIC_RESTORE_CAPABILITY,
    LAYOUT_DRAWN_GROUP_RATIOS_CAPABILITY,
    LAYOUT_INTENTS_RUNTIME_CAPABILITY,
    LAYOUT_MOVE_PANE_TO_TAB_CAPABILITY,
    LAYOUT_MOVE_TAB_TO_WORKSPACE_CAPABILITY,
    LAYOUT_REOPEN_HELD_PANES_CAPABILITY,
    LAYOUT_EMPTY_GROUPS_CAPABILITY,
    LAYOUT_REMOTE_CLIENT_CAPABILITY
  ]
  if (manualAccountMovesEnabled('claude')) {
    capabilities.push(KEPT_CLAUDE_CREATE)
  }
  if (imessageConnectorOn()) {
    capabilities.push(IMESSAGE_HOST_CAPABILITY)
  }
  // Switch point: e2e simulates older unread hosts without retaining an old binary.
  if (ORCA_SIDEBAR_INPUTS_IS_MAIN && process.env.ORCA_E2E_OLDER_UNREAD_HOST !== '1') {
    capabilities.push(WORKSPACE_UNREAD_HOST_RAISES_CAPABILITY)
  }
  return capabilities
}
