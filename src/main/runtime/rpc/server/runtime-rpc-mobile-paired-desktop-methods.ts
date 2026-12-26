import type { RpcMethodListedByHand } from '../callers/rpc-method-callers'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'

/** Phone methods the relaying Mac always answers itself, even when the call names a server. */
export const PAIRED_DESKTOP_METHODS = [
  'ui.get',
  'ui.mutateOrcaHookTrust',
  'ui.recordFeatureInteraction',
  'ui.set',
  'ui.setWorkspaceNotificationMuted',
  // The desktop's accounts pane and project pickers target its active runtime, not a workspace's host.
  'accounts.consumeCodexResetCredit',
  'accounts.useClaudeResetGrant',
  // Adds or re-authenticates a Claude/Codex account on the Mac whose accounts.list the phone shows.
  'accounts.hostSignInCancel',
  'accounts.hostSignInStart',
  'accounts.hostSignInSubmitCode',
  'accounts.hostSignInWait',
  'accounts.list',
  // Removing a saved login asks the person to confirm on the phone first.
  'accounts.removeClaude',
  'accounts.removeCodex',
  'accounts.renameClaude',
  'accounts.renameCodex',
  'accounts.usageLimitedAgents',
  'accounts.continueLimitedAgents',
  'accounts.selectClaude',
  'accounts.selectCodex',
  'accounts.selectCodexForTarget',
  // OpenCode and Devin profiles, listed in the same accounts.list snapshot.
  'accounts.selectData',
  'accounts.subscribe',
  'accounts.unsubscribe',
  // User preferences live on the Mac; the phone's settings screens mirror the desktop's.
  'settings.get',
  'settings.getTerminalQuickCommands',
  'settings.mutateNativeChatSessionOptions',
  'settings.update',
  'settings.updateTerminalQuickCommands',
  'terminal.getAutoRestoreFit',
  'terminal.setAutoRestoreFit',
  // The desktop's own repo icons, as small data URLs.
  'sidebarInputs.repoIcons',
  // Per-section collapse and the sidebar feed exist only with ORCA_SIDEBAR_INPUTS=main.
  ...(ORCA_SIDEBAR_INPUTS_IS_MAIN ? (['ui.setCollapsed', 'sidebarInputs.read'] as const) : [])
] as const satisfies readonly RpcMethodListedByHand[]
