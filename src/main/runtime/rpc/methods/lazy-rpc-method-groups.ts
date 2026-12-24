import { ORCAD_TERMINAL_CENSUS_METHOD } from '../../../../shared/remote-runtime/orcad-lifecycle/orcad-terminal-census'
import { ACCOUNT_STREAMING_METHOD_NAMES } from './accounts/account-streaming-method-names'
import { AUTO_NAME_RPC_METHODS } from '../../../../shared/worktree/branch-auto-rename-attempt'
import { AGENT_SESSION_AGENTS_METHOD } from '../../../../shared/agent-session/agent-discovery/agent-session-registered-agents'
import { AGENT_SESSION_AVAILABILITY_METHOD } from '../../../../shared/agent-session/agent-discovery/agent-session-agent-availability'
import { AGENT_SESSION_ATTACHMENT_STREAM_METHOD } from '../../../../shared/agent-session/agent-session-attachment-upload-stream'
import { prefixRpcMethodGroup as group, type LazyRpcMethodGroup } from '../lazy-rpc-method-group'
import { loadOrchestrationDbClass } from '../../orchestration/db/orchestration-db-class'
import { LAZY_BROWSER_RPC_METHOD_GROUPS } from './lazy-browser-rpc-method-groups'
import { LAZY_HOST_RPC_METHOD_GROUPS } from './lazy-host-rpc-method-groups'
import {
  LAZY_BOT_RPC_METHOD_GROUPS,
  LAZY_INTEGRATION_RPC_METHOD_GROUPS
} from './lazy-integration-rpc-method-groups'

const SERVICE_GROUPS = [
  group(['ssh.'], async () => (await import('./ssh/ssh')).SSH_METHODS),
  group([], async () => (await import('./plugins/plugin-list-rpc')).PLUGIN_LIST_METHODS, {
    exactNames: ['plugins.list']
  }),
  group(['plugins.'], async () => {
    const [a, b, c, d, e] = await Promise.all([
      import('./plugins/plugins'),
      import('./plugins/plugin-view'),
      import('./plugins/plugin-dev-emit'),
      import('./plugins/plugin-dev-request'),
      import('./plugins/plugin-install-methods')
    ])
    return [
      ...a.PLUGIN_METHODS,
      ...b.PLUGIN_VIEW_METHODS,
      ...c.PLUGIN_DEV_EMIT_METHODS,
      ...d.PLUGIN_DEV_REQUEST_METHODS,
      ...e.PLUGIN_INSTALL_METHODS
    ]
  }),
  group(['updater.'], async () => (await import('./updater/updater')).UPDATER_METHODS),
  group(['aiVault.'], async () => (await import('./history/ai-vault')).AI_VAULT_METHODS),
  group(['preflight.'], async () => (await import('./preflight/preflight')).PREFLIGHT_METHODS),
  group(
    ['workspacePorts.'],
    async () => (await import('./workspace-ports/workspace-ports')).WORKSPACE_PORT_METHODS
  ),
  group(
    [],
    async () =>
      (await import('./workspace-ports/network-port-forward')).NETWORK_PORT_FORWARD_METHODS,
    { exactNames: ['network.portForward'], streamingNames: ['network.portForward'] }
  ),
  group([], async () => (await import('./host-management/recipe-vm-wake')).RECIPE_VM_WAKE_METHODS, {
    exactNames: ['runtimeEnvironment.wakeRecipeVm']
  }),
  group(
    [],
    async () => (await import('./host-management/wsl-host-reconnect')).WSL_HOST_RECONNECT_METHODS,
    { exactNames: ['runtimeEnvironment.reconnectWslHost'] }
  ),
  group(
    [],
    async () => (await import('./host-management/environment-doctor')).ENVIRONMENT_DOCTOR_METHODS,
    { exactNames: ['environment.doctor'] }
  ),
  group(
    ['managedRuntime.'],
    async () =>
      (await import('./host-management/managed-runtime-install')).MANAGED_RUNTIME_INSTALL_METHODS,
    { streamingNames: ['managedRuntime.subscribe'] }
  ),
  group(
    ['agentCliUpdate.'],
    async () => (await import('./host-management/agent-cli-update')).AGENT_CLI_UPDATE_METHODS,
    { streamingNames: ['agentCliUpdate.subscribe'] }
  ),
  group(['pairing.'], async () => (await import('./pairing/pairing')).PAIRING_METHODS, {
    exactNames: ['host.peerDesktops', 'host.declareClient', 'host.declareAccount']
  }),
  group(['mobileRelay.', 'mobileWeb.'], async () => {
    const [
      { MOBILE_RELAY_HOSTS_METHODS },
      { MOBILE_PROJECT_SECTIONS_METHODS },
      { MOBILE_WEB_BUNDLE_METHODS }
    ] = await Promise.all([
      import('./pairing/mobile-relay-hosts'),
      import('./mobile-delivery/mobile-project-sections'),
      import('./mobile-delivery/mobile-web-bundle')
    ])
    return [
      ...MOBILE_RELAY_HOSTS_METHODS,
      ...MOBILE_PROJECT_SECTIONS_METHODS,
      ...MOBILE_WEB_BUNDLE_METHODS
    ]
  }),
  group(
    ['orchestration.'],
    async () => {
      const [{ ORCHESTRATION_METHODS }] = await Promise.all([
        import('./orchestration/orchestration'),
        loadOrchestrationDbClass()
      ])
      return ORCHESTRATION_METHODS
    },
    {
      streamingNames: [
        'orchestration.workerApprovalsSubscribe',
        'orchestration.workerDockSubscribe'
      ]
    }
  )
] as const satisfies readonly LazyRpcMethodGroup[]

const REPOSITORY_GROUPS = [
  group(
    ['accounts.'],
    async () => {
      const [{ ACCOUNT_METHODS }, { ANTIGRAVITY_ACCOUNT_METHODS }, { USAGE_CREDENTIAL_METHODS }] =
        await Promise.all([
          import('./accounts/accounts'),
          import('./accounts/antigravity-accounts'),
          import('./accounts/usage-credentials')
        ])
      return [...ACCOUNT_METHODS, ...ANTIGRAVITY_ACCOUNT_METHODS, ...USAGE_CREDENTIAL_METHODS]
    },
    { streamingNames: ACCOUNT_STREAMING_METHOD_NAMES }
  ),
  group(['orcaAccount.'], async () => (await import('./orca-account')).ORCA_ACCOUNT_METHODS, {
    streamingNames: ['orcaAccount.subscribe']
  }),
  group(['github.'], async () => (await import('./source-control/github/github')).GITHUB_METHODS),
  group(['stats.'], async () => (await import('./host-management/stats')).STATS_METHODS),
  group(
    ['usage.'],
    async () => (await import('./host-management/usage-analytics')).USAGE_ANALYTICS_METHODS
  ),
  group(['pairedServerAsks.'], async () => {
    const [{ PAIRED_SERVER_ASKS_METHODS }] = await Promise.all([
      import('./paired-server-asks/paired-server-asks-methods'),
      loadOrchestrationDbClass()
    ])
    return PAIRED_SERVER_ASKS_METHODS
  }),
  group(['reference.'], async () => (await import('./reference/reference')).REFERENCE_METHODS),
  group(
    [],
    async () => (await import('./workspaces/worktree-archive-methods')).WORKTREE_ARCHIVE_METHODS,
    { exactNames: ['worktree.archive', 'worktree.restore'] }
  ),
  group(
    ['orcad.migration.'],
    async () => (await import('./orcad/orcad-migration')).ORCAD_MIGRATION_METHODS
  ),
  group(['files.'], async () => (await import('./files/files')).FILE_METHODS, {
    streamingNames: ['files.watch']
  }),
  group(['git.'], async () => (await import('./source-control/git/git')).GIT_METHODS),
  group(['clipboard.'], async () => (await import('./clipboard/clipboard')).CLIPBOARD_METHODS)
] as const satisfies readonly LazyRpcMethodGroup[]

const SESSION_GROUPS = [
  group(
    ['notifications.'],
    async () => (await import('./notifications/notifications')).NOTIFICATION_METHODS,
    { streamingNames: ['notifications.subscribe'] }
  ),
  group([], async () => (await import('./agent-launch/agent-launch')).AGENT_LAUNCH_METHODS, {
    exactNames: ['agent.launch', 'agent.launchReplay']
  }),
  group(
    ['agent.'],
    async () =>
      (await import('./agent-conversations/agent-conversation-methods')).AGENT_CONVERSATION_METHODS
  ),
  group(
    ['nativeChat.'],
    async () => (await import('./native-chat/native-chat')).NATIVE_CHAT_METHODS,
    { streamingNames: ['nativeChat.subscribe'] }
  ),
  group(
    [],
    async () =>
      (await import('./structured-sessions/catalog/structured-agent-session-agents'))
        .STRUCTURED_AGENT_SESSION_AGENTS_METHODS,
    {
      exactNames: [AGENT_SESSION_AGENTS_METHOD, AGENT_SESSION_AVAILABILITY_METHOD],
      streamingNames: [AGENT_SESSION_AVAILABILITY_METHOD]
    }
  ),
  group(
    [],
    async () => (await import('./orcad/orcad-terminal-census')).ORCAD_TERMINAL_CENSUS_METHODS,
    { exactNames: [ORCAD_TERMINAL_CENSUS_METHOD] }
  ),
  group(
    [],
    async () =>
      (await import('./terminal/session-terminal-scrollback')).SESSION_TERMINAL_SCROLLBACK_METHODS,
    { exactNames: ['session.readTerminalScrollback'] }
  ),
  group(
    [],
    async () =>
      (await import('./workspaces/worktree-auto-name-methods')).WORKTREE_AUTO_NAME_METHODS,
    { exactNames: Object.values(AUTO_NAME_RPC_METHODS) }
  ),
  group(['worktree.'], async () => (await import('./workspaces/worktree')).WORKTREE_METHODS),
  group(
    ['workspaceCleanup.'],
    async () =>
      (await import('./workspaces/workspace-cleanup-runner-methods'))
        .WORKSPACE_CLEANUP_RUNNER_METHODS
  ),
  group(
    ['repo.', 'project.', 'projectGroup.', 'projectHostSetup.', 'folderWorkspace.'],
    async () => (await import('./projects/repo')).REPO_METHODS
  ),
  group(
    ['session.tabs.', 'markdown.'],
    async () => {
      const [{ SESSION_TAB_METHODS }, { SESSION_TAB_OPEN_FILE_METHOD }] = await Promise.all([
        import('./session-tabs/session-tabs'),
        import('./session-tabs/session-tab-open-file-method')
      ])
      return [...SESSION_TAB_METHODS, SESSION_TAB_OPEN_FILE_METHOD]
    },
    { streamingNames: ['session.tabs.subscribe', 'session.tabs.subscribeAll'] }
  ),
  group([], async () => (await import('./terminal/terminal-orphan')).TERMINAL_ORPHAN_METHODS, {
    exactNames: ['terminal.adoptOrphans']
  }),
  group([], async () => (await import('./terminal/agent-session')).AGENT_SESSION_METHODS, {
    exactNames: ['terminal.ensureAgentSession', 'terminal.createAgentSession']
  }),
  group(
    ['terminal.', 'agentTeams.'],
    async () => (await import('./terminal/terminal')).TERMINAL_METHODS,
    {
      streamingNames: [
        'terminal.subscribe',
        'terminal.multiplex',
        'terminal.subscribeClaudeAgentViews'
      ]
    }
  ),
  group(
    ['agentSessionAttachment.'],
    async () =>
      (await import('./structured-sessions/attachments/structured-agent-session-attachments'))
        .STRUCTURED_AGENT_SESSION_ATTACHMENT_METHODS,
    { streamingNames: [AGENT_SESSION_ATTACHMENT_STREAM_METHOD] }
  ),
  group(
    [],
    async () =>
      (await import('./structured-sessions/attachments/structured-agent-session-visual'))
        .STRUCTURED_AGENT_SESSION_VISUAL_METHODS,
    { exactNames: ['agentSession.readVisual', 'agentSession.readVisualImage'] }
  ),
  group(
    ['agentSession.'],
    async () =>
      (await import('./structured-sessions/structured-agent-session'))
        .STRUCTURED_AGENT_SESSION_METHODS,
    {
      streamingNames: [
        'agentSession.subscribe',
        'agentSession.subscribeStatus',
        'agentSession.subscribeTurnCompletions'
      ]
    }
  ),
  group(
    ['terminalDaemon.'],
    async () => (await import('./terminal/terminal-daemon')).TERMINAL_DAEMON_METHODS
  ),
  group(
    ['agentActivity.'],
    async () => (await import('./workspaces/agent-activity-methods')).AGENT_ACTIVITY_METHODS
  ),
  group(
    ['window.'],
    async () => (await import('./window-ownership/window-ownership')).WINDOW_OWNERSHIP_METHODS
  ),
  group(
    ['ui.', 'settings.'],
    async () => (await import('./client-state/client-ui')).CLIENT_UI_METHODS
  )
] as const satisfies readonly LazyRpcMethodGroup[]

// Each list is its own declaration: one type of every method is too long to emit.
export const DEFAULT_LAZY_RPC_METHOD_GROUPS: readonly [
  ...typeof LAZY_BOT_RPC_METHOD_GROUPS,
  ...typeof LAZY_INTEGRATION_RPC_METHOD_GROUPS,
  ...typeof LAZY_HOST_RPC_METHOD_GROUPS,
  ...typeof SERVICE_GROUPS,
  ...typeof LAZY_BROWSER_RPC_METHOD_GROUPS,
  ...typeof REPOSITORY_GROUPS,
  ...typeof SESSION_GROUPS
] = [
  ...LAZY_BOT_RPC_METHOD_GROUPS,
  ...LAZY_INTEGRATION_RPC_METHOD_GROUPS,
  ...LAZY_HOST_RPC_METHOD_GROUPS,
  ...SERVICE_GROUPS,
  ...LAZY_BROWSER_RPC_METHOD_GROUPS,
  ...REPOSITORY_GROUPS,
  ...SESSION_GROUPS
]
