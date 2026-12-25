import {
  SHARED_BOTS_PHONE_ACCEPT_METHOD,
  SHARED_BOTS_PHONE_DECLINE_METHOD,
  SHARED_BOTS_PHONE_LIST_METHOD,
  SHARED_BOTS_PHONE_PROVISION_METHOD
} from '../../../../shared/bots/sharing/bot-share-phone'
import { ORCA_SIDEBAR_INPUTS_IS_MAIN } from '../../../../shared/sidebar-list/feed/sidebar-inputs-switch'
import { MOBILE_MANAGED_SERVER_RPC_METHODS } from './runtime-rpc-mobile-host-update-methods'

/** Phone methods the relaying Mac always answers itself, even when the call names a server. */
export const PAIRED_DESKTOP_METHODS = [
  // Device and pairing concerns of the phone's own pairing.
  'mobileWeb.bundle.brotliRange',
  'mobileWeb.bundle.chunk',
  'mobileWeb.bundle.localeCatalog',
  'mobileWeb.bundle.manifest',
  'mobileWeb.bundle.range',
  'notifications.getMissedSince',
  'notifications.registerPush',
  'notifications.subscribe',
  'notifications.testPush',
  'notifications.unregisterPush',
  'notifications.unsubscribe',
  'pairing.getEndpoints',
  'pairing.getDirectEndpoints',
  'pairing.provisionRelay',
  'pairing.registerDeviceKey',
  'pairing.exchangeTicket',
  'pairing.renewPhonePass',
  // The agents shared with this computer's account, and the phone's own key to each.
  SHARED_BOTS_PHONE_LIST_METHOD,
  SHARED_BOTS_PHONE_PROVISION_METHOD,
  SHARED_BOTS_PHONE_ACCEPT_METHOD,
  SHARED_BOTS_PHONE_DECLINE_METHOD,
  // The configured servers the desktop shows, and their workspace lists as it last fetched them.
  'mobileRelay.hosts.list',
  'mobileRelay.hosts.worktrees',
  'mobileRelay.hosts.unwatchRows',
  // The sidebar's Project grouping inputs, as the desktop window last published them.
  'mobileRelay.projectSections',
  'speech.dictation.cancel',
  'speech.dictation.chunk',
  'speech.dictation.finish',
  'speech.dictation.setup',
  'speech.dictation.start',
  'speech.models.delete',
  'speech.models.download',
  'speech.models.list',
  // The Mac also forwards it to every open server connection of that phone.
  'runtime.clientCapabilities.update',
  // The Mac republishes host changes it already observes.
  'runtime.clientEvents.subscribe',
  'runtime.clientEvents.unsubscribe',
  // Tunnel frames arrive on this Mac's socket, so a relayed server could never receive them. The Mac reaches local
  // and SSH workspaces itself; a server's workspace is unknown here, so the phone falls back to streaming.
  'network.mobileBrowserTunnel',
  'network.mobileBrowserTunnel.unsubscribe',
  // Its shell has no network: the host that served the page fetches a Markdown file's remote images.
  'linkPreview.image',
  'diagnostics.memory',
  'stats.summary',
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
  // The paired desktop owns the cloud session. Phones may only read the library.
  'artifacts.mobileAvailability',
  'artifacts.mobileList',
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
  'github.project.addIssueCommentBySlug',
  'github.project.clearItemField',
  'github.project.deleteIssueCommentBySlug',
  'github.project.listAccessible',
  'github.project.listAssignableUsersBySlug',
  'github.project.listIssueTypesBySlug',
  'github.project.listLabelsBySlug',
  'github.project.listViews',
  'github.project.resolveRef',
  'github.project.updateIssueBySlug',
  'github.project.updateIssueCommentBySlug',
  'github.project.updateIssueTypeBySlug',
  'github.project.updateItemField',
  'github.project.updatePullRequestBySlug',
  'github.project.viewTable',
  'github.project.workItemDetailsBySlug',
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
  ...MOBILE_MANAGED_SERVER_RPC_METHODS,
  // Per-section collapse and the sidebar feed exist only with ORCA_SIDEBAR_INPUTS=main.
  ...(ORCA_SIDEBAR_INPUTS_IS_MAIN ? (['ui.setCollapsed', 'sidebarInputs.read'] as const) : [])
] as const
