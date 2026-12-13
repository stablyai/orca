import { EAGER_CORE_RPC_METHODS, EAGER_SERVICE_RPC_METHODS } from './eager-rpc-method-registry'
import { DESKTOP_WINDOW_METHODS } from './host-management/desktop-window'
import { AGENT_HOOK_METHODS } from './agent-hooks/agent-hooks'
import { HOST_CAPABILITY_METHODS } from './host-management/host-capabilities'
import { RUNTIME_CLIENT_CAPABILITY_METHODS } from './client-events/runtime-client-capabilities'
import { SIDEBAR_REPO_ICON_METHODS } from './sidebar-inputs/sidebar-repo-icons'
import { REPO_METHODS } from './projects/repo'
import { WORKTREE_METHODS } from './workspaces/worktree'
import { SESSION_TAB_METHODS } from './session-tabs/session-tabs'
import { BOT_RPC_METHODS } from './bot-rpc-methods'
import { CONNECTOR_METHODS } from './connectors/connector'
import { CONNECTOR_SLACK_MIRROR_METHODS } from './connectors/connector-slack-mirror'
import { GOOGLE_METHODS } from './google'
import { GOOGLE_READ_METHODS } from './google-read'
import { GOOGLE_FILES_METHODS } from './google-files'
import { GOOGLE_WRITE_METHODS } from './google-write'
import { SPEECH_METHODS } from './speech/speech'
import { EMULATOR_METHODS } from './emulator/emulator'
import { GITLAB_METHODS } from './source-control/gitlab/gitlab'
import { BITBUCKET_METHODS } from './source-control/bitbucket/bitbucket'
import { HOSTED_REVIEW_METHODS } from './source-control/reviews/hosted-review'
import { LINEAR_METHODS } from './integrations/linear/linear'
import { LINEAR_AGENT_ACCESS_METHODS } from './integrations/linear/linear-agent-access'
import { JIRA_METHODS } from './integrations/jira/jira'
import { COMPUTER_METHODS } from './computer/computer'
import { AUTOMATION_METHODS } from './automations/automations'
import { AUTOMATIC_WORK_METHODS } from './automations/automatic-work'
import { ARTIFACT_METHODS } from './artifacts/artifacts'
import { SKILL_METHODS } from './skills/skills'
import { LINK_PREVIEW_METHODS } from './link-preview/link-preview'
import { DIAGNOSTICS_METHODS } from './host-management/diagnostics'
import { MANAGED_SERVER_METHODS } from './host-management/managed-server'
import { AI_VAULT_METHODS } from './history/ai-vault'
import { MANAGED_RUNTIME_INSTALL_METHODS } from './host-management/managed-runtime-install'
import { AGENT_CLI_UPDATE_METHODS } from './host-management/agent-cli-update'
import { SSH_METHODS } from './ssh/ssh'
import { PLUGIN_METHODS } from './plugins/plugins'
import { PLUGIN_VIEW_METHODS } from './plugins/plugin-view'
import { PLUGIN_DEV_EMIT_METHODS } from './plugins/plugin-dev-emit'
import { PLUGIN_DEV_REQUEST_METHODS } from './plugins/plugin-dev-request'
import { PLUGIN_INSTALL_METHODS } from './plugins/plugin-install-methods'
import { UPDATER_METHODS } from './updater/updater'
import { PREFLIGHT_METHODS } from './preflight/preflight'
import { WORKSPACE_PORT_METHODS } from './workspace-ports/workspace-ports'
import { NETWORK_PORT_FORWARD_METHODS } from './workspace-ports/network-port-forward'
import { RECIPE_VM_WAKE_METHODS } from './host-management/recipe-vm-wake'
import { ORCA_CLOUD_DEVICE_ENROLLMENT_METHODS } from './orca-cloud/orca-cloud-device-enrollment'
import { CLOUD_SSH_METHODS } from './cloud-ssh/cloud-ssh-methods'
import { SECRET_LIST_METHODS } from './secrets/secret-list'
import { SECRET_REQUEST_METHODS } from './secrets/secret-requests'
import { LOCAL_COMMAND_METHODS } from './local-commands/local-command-methods'
import { ENVIRONMENT_DOCTOR_METHODS } from './host-management/environment-doctor'
import { CLOUD_ENVIRONMENT_METHODS_RPC } from './cloud-environments/cloud-environments'
import { PAIRING_METHODS } from './pairing/pairing'
import { MOBILE_RELAY_HOSTS_METHODS } from './pairing/mobile-relay-hosts'
import { MOBILE_PROJECT_SECTIONS_METHODS } from './mobile-delivery/mobile-project-sections'
import { MOBILE_WEB_BUNDLE_METHODS } from './mobile-delivery/mobile-web-bundle'
import { ORCHESTRATION_METHODS } from './orchestration/orchestration'
import { PAIRED_SERVER_ASKS_METHODS } from './paired-server-asks/paired-server-asks-methods'
import { REFERENCE_METHODS } from './reference/reference'
import { BROWSER_CORE_METHODS } from './browser/browser-core'
import { BROWSER_IDENTITY_METHODS } from './browser/browser-identity-rpc'
import { BROWSER_EXTRA_METHODS } from './browser/browser-extras'
import { BROWSER_SCREENCAST_METHODS } from './browser/browser-screencast'
import { BROWSER_GRAB_METHODS } from './browser/browser-grab'
import { BROWSER_CLIENT_HOST_METHODS } from './browser/browser-client-host'
import { DESKTOP_BROWSER_BRIDGE_RPC_METHODS } from './browser/desktop-browser-bridge'
import { BROWSER_CLIENT_FILE_CHANNEL_METHODS } from './browser/browser-client-file-channel'
import { BROWSER_NETWORK_TUNNEL_METHODS } from './browser/browser-network-tunnel'
import { STATS_METHODS } from './host-management/stats'
import { USAGE_ANALYTICS_METHODS } from './host-management/usage-analytics'
import { ACCOUNT_METHODS } from './accounts/accounts'
import { AGENT_CONFIG_METHODS } from './agent-config/agent-mcp-sync-method'
import { ANTIGRAVITY_ACCOUNT_METHODS } from './accounts/antigravity-accounts'
import { ORCA_ACCOUNT_METHODS } from './orca-account'
import { USAGE_CREDENTIAL_METHODS } from './accounts/usage-credentials'
import { GITHUB_METHODS } from './source-control/github/github'
import { ORCAD_MIGRATION_METHODS } from './orcad/orcad-migration'
import { WORKSPACE_CLEANUP_RUNNER_METHODS } from './workspaces/workspace-cleanup-runner-methods'
import { WORKSPACE_CLEANUP_SCAN_METHODS } from './workspaces/workspace-cleanup-scan-method'
import { WORKTREE_ARCHIVE_METHODS } from './workspaces/worktree-archive-methods'
import { AGENT_CONVERSATION_METHODS } from './agent-conversations/agent-conversation-methods'
import { NOTIFICATION_METHODS } from './notifications/notifications'
import { SESSION_TAB_OPEN_FILE_METHOD } from './session-tabs/session-tab-open-file-method'
import { FILE_METHODS } from './files/files'
import { FILE_STAT_MANY_METHODS } from './files/files-stat-many-methods'
import { GIT_METHODS } from './source-control/git/git'
import { CLIPBOARD_METHODS } from './clipboard/clipboard'
import { ORCAD_TERMINAL_CENSUS_METHODS } from './orcad/orcad-terminal-census'
import { ORCAD_WORK_VERDICT_METHODS } from './orcad/orcad-work-verdict-method'
import { ORCAD_DISK_USAGE_METHODS } from './orcad/orcad-disk-usage-method'
import { SESSION_TERMINAL_SCROLLBACK_METHODS } from './terminal/session-terminal-scrollback'
import { WORKTREE_AUTO_NAME_METHODS } from './workspaces/worktree-auto-name-methods'
import { TERMINAL_ORPHAN_METHODS } from './terminal/terminal-orphan'
import { TERMINAL_METHODS } from './terminal/terminal'
import { AGENT_SESSION_METHODS } from './terminal/agent-session'
import { STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS } from './structured-sessions/attachments/structured-agent-session-attachments'
import { STRUCTURED_AGENT_SESSION_VISUAL_METHODS } from './structured-sessions/attachments/structured-agent-session-visual'
import { STRUCTURED_AGENT_SESSION_AGENTS_METHODS } from './structured-sessions/catalog/structured-agent-session-agents'
import { STRUCTURED_AGENT_SESSION_METHODS } from './structured-sessions/structured-agent-session'
import { STRUCTURED_AGENT_SESSION_CHECKPOINT_METHODS } from './structured-sessions/conversation/structured-agent-session-checkpoint-methods'
import { AGENT_ACTIVITY_METHODS } from './workspaces/agent-activity-methods'
import { TERMINAL_DAEMON_METHODS } from './terminal/terminal-daemon'
import { CLIENT_UI_METHODS } from './client-state/client-ui'
import { AGENT_LAUNCH_METHODS } from './agent-launch/agent-launch'
import { NATIVE_CHAT_METHODS } from './native-chat/native-chat'

const CORE_RPC_METHODS = [
  ...EAGER_CORE_RPC_METHODS,
  ...DESKTOP_WINDOW_METHODS,
  ...AGENT_HOOK_METHODS,
  ...REPO_METHODS,
  ...WORKTREE_METHODS,
  ...ARTIFACT_METHODS,
  ...AUTOMATION_METHODS,
  ...CONNECTOR_METHODS,
  ...CONNECTOR_SLACK_MIRROR_METHODS,
  ...AI_VAULT_METHODS,
  ...MANAGED_RUNTIME_INSTALL_METHODS,
  ...AGENT_CLI_UPDATE_METHODS,
  ...PAIRED_SERVER_ASKS_METHODS,
  ...REFERENCE_METHODS,
  ...ORCAD_MIGRATION_METHODS,
  ...WORKSPACE_CLEANUP_RUNNER_METHODS,
  ...WORKSPACE_CLEANUP_SCAN_METHODS,
  ...WORKTREE_ARCHIVE_METHODS,
  ...AGENT_CONVERSATION_METHODS,
  ...ORCAD_TERMINAL_CENSUS_METHODS,
  ...ORCAD_WORK_VERDICT_METHODS,
  ...ORCAD_DISK_USAGE_METHODS,
  ...SESSION_TERMINAL_SCROLLBACK_METHODS,
  ...WORKTREE_AUTO_NAME_METHODS,
  ...AGENT_SESSION_METHODS,
  ...STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS,
  ...STRUCTURED_AGENT_SESSION_VISUAL_METHODS,
  ...STRUCTURED_AGENT_SESSION_AGENTS_METHODS,
  ...STRUCTURED_AGENT_SESSION_METHODS,
  ...STRUCTURED_AGENT_SESSION_CHECKPOINT_METHODS,
  ...AGENT_ACTIVITY_METHODS,
  ...AGENT_LAUNCH_METHODS
] as const

const SERVICE_RPC_METHODS = [
  ...EAGER_SERVICE_RPC_METHODS,
  ...HOST_CAPABILITY_METHODS,
  ...RUNTIME_CLIENT_CAPABILITY_METHODS,
  ...SIDEBAR_REPO_ICON_METHODS,
  ...SESSION_TAB_METHODS,
  ...GOOGLE_METHODS,
  ...GOOGLE_READ_METHODS,
  ...GOOGLE_FILES_METHODS,
  ...GOOGLE_WRITE_METHODS,
  ...SPEECH_METHODS,
  ...EMULATOR_METHODS,
  ...GITLAB_METHODS,
  ...BITBUCKET_METHODS,
  ...HOSTED_REVIEW_METHODS,
  ...LINEAR_METHODS,
  ...LINEAR_AGENT_ACCESS_METHODS,
  ...JIRA_METHODS,
  ...COMPUTER_METHODS,
  ...AUTOMATIC_WORK_METHODS,
  ...SKILL_METHODS,
  ...LINK_PREVIEW_METHODS,
  ...DIAGNOSTICS_METHODS,
  ...MANAGED_SERVER_METHODS,
  ...SSH_METHODS,
  ...PLUGIN_METHODS,
  ...PLUGIN_VIEW_METHODS,
  ...PLUGIN_DEV_EMIT_METHODS,
  ...PLUGIN_DEV_REQUEST_METHODS,
  ...PLUGIN_INSTALL_METHODS,
  ...UPDATER_METHODS,
  ...PREFLIGHT_METHODS,
  ...WORKSPACE_PORT_METHODS,
  ...NETWORK_PORT_FORWARD_METHODS,
  ...RECIPE_VM_WAKE_METHODS,
  ...ORCA_CLOUD_DEVICE_ENROLLMENT_METHODS,
  ...SECRET_REQUEST_METHODS,
  ...SECRET_LIST_METHODS,
  ...LOCAL_COMMAND_METHODS,
  ...CLOUD_SSH_METHODS,
  ...ENVIRONMENT_DOCTOR_METHODS,
  ...CLOUD_ENVIRONMENT_METHODS_RPC,
  ...PAIRING_METHODS,
  ...MOBILE_RELAY_HOSTS_METHODS,
  ...MOBILE_PROJECT_SECTIONS_METHODS,
  ...MOBILE_WEB_BUNDLE_METHODS,
  ...ORCHESTRATION_METHODS,
  ...BROWSER_CORE_METHODS,
  ...BROWSER_IDENTITY_METHODS,
  ...BROWSER_SCREENCAST_METHODS,
  ...BROWSER_GRAB_METHODS,
  ...BROWSER_EXTRA_METHODS,
  ...BROWSER_CLIENT_HOST_METHODS,
  ...DESKTOP_BROWSER_BRIDGE_RPC_METHODS,
  ...BROWSER_CLIENT_FILE_CHANNEL_METHODS,
  ...BROWSER_NETWORK_TUNNEL_METHODS,
  ...STATS_METHODS,
  ...USAGE_ANALYTICS_METHODS,
  ...ACCOUNT_METHODS,
  ...AGENT_CONFIG_METHODS,
  ...ANTIGRAVITY_ACCOUNT_METHODS,
  ...ORCA_ACCOUNT_METHODS,
  ...USAGE_CREDENTIAL_METHODS,
  SESSION_TAB_OPEN_FILE_METHOD,
  ...GITHUB_METHODS,
  ...NOTIFICATION_METHODS,
  ...FILE_METHODS,
  ...FILE_STAT_MANY_METHODS,
  ...GIT_METHODS,
  ...CLIPBOARD_METHODS,
  ...TERMINAL_ORPHAN_METHODS,
  ...TERMINAL_METHODS,
  ...TERMINAL_DAEMON_METHODS,
  ...CLIENT_UI_METHODS,
  ...NATIVE_CHAT_METHODS
] as const

type ConcatMethods<A extends readonly unknown[], B extends readonly unknown[]> = readonly [
  ...A,
  ...B
]

// Named segments keep declaration serialization bounded without erasing method params.
export const ALL_RPC_METHODS: ConcatMethods<
  ConcatMethods<typeof CORE_RPC_METHODS, typeof BOT_RPC_METHODS>,
  typeof SERVICE_RPC_METHODS
> = [...CORE_RPC_METHODS, ...BOT_RPC_METHODS, ...SERVICE_RPC_METHODS] as const
