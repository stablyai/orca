import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { nativeChatShellEnvironmentPolicy } from '#shared/native-chat/settings/native-chat-shell-environment'
import { claudeCliFlagSupport } from '../../../claude/cli-capabilities/claude-cli-flag-support'
import { claudeStructuredAuthPolicyForSettings } from '../../../claude-accounts/runtime-auth/claude-structured-auth-policy'
import { resolveStructuredAgentCommandAsync } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { structuredAgentConfiguredArgs } from '../../../native-chat/agent-launch/structured-agent-configured-args'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { wslMovedChatFolder } from '../../../persistence/moving-wsl-projects/desktop-state/wsl-moved-chat-drive-refresh'
import { resolveStructuredCodexAccountKind } from '../../agent-session/environment/structured-agent-account-home'
import type { StructuredAgentModelCatalogDeps } from '../../agent-session/installation/structured-agent-runtime-registration-types'
import type { StructuredAgentSessionRuntimeDeps } from '../../agent-session/installation/structured-agent-session-runtime-contract'
import { triggerLocalWorktreePushTargetMaterialization } from '../../terminal/launch/runtime-terminal-spawn-push-target-materialization'
import type { StructuredChatHost, StructuredChatHostDeps } from './structured-chat-host-contract'

type AgentModelCatalogDeps = StructuredAgentModelCatalogDeps &
  Pick<
    StructuredAgentSessionRuntimeDeps,
    'bindClaudeRateLimits' | 'createWorkspacePathResolver' | 'requestSessionPushTarget'
  >

/** How the chat host and the model catalog both start an agent: its command, arguments, account and folder. */
export function agentModelCatalogDeps(
  { host, catalog }: StructuredChatHostDeps,
  {
    structuredAccountHomes,
    structuredAgentLaunchEnv
  }: Pick<StructuredChatHost, 'structuredAccountHomes' | 'structuredAgentLaunchEnv'>
): AgentModelCatalogDeps {
  const getSettings = () => host.requireStore().getSettings()
  const { prepareCodexCatalogProbeHome } = host.inputs
  return {
    stateDirectory: getProfileUserDataPath(),
    // A moved project's chat keeps its folder once its row is gone or its drive letter is reused.
    resolveWorkspacePath: async (workspaceId) =>
      wslMovedChatFolder(host.store, workspaceId) ??
      catalog.resolveRuntimeWorkspacePath(workspaceId),
    createWorkspacePathResolver: () => catalog.createRuntimeWorkspacePathResolver(),
    // A chat can start without a user act, so it never wakes a stopped WSL distro for this.
    requestSessionPushTarget: ({ location }) =>
      triggerLocalWorktreePushTargetMaterialization(location.workspaceId, host.requireStore(), {
        wslUserStart: false
      }),
    resolveClaudeCommand: (options) =>
      resolveStructuredAgentCommandAsync('claude', getSettings(), options),
    claudeCliFlags: claudeCliFlagSupport,
    resolveCodexCommand: (options) =>
      resolveStructuredAgentCommandAsync('codex', getSettings(), options),
    resolveLaunchArgs: (agent) => structuredAgentConfiguredArgs(agent, getSettings()),
    resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(getSettings()),
    resolveClaudeAuthPolicy: () => claudeStructuredAuthPolicyForSettings(getSettings()),
    resolveAgentLaunchEnv: (agent) =>
      isTuiAgent(agent) ? structuredAgentLaunchEnv(agent, getSettings()) : {},
    resolveAgentCommandSettings: () => getSettings(),
    resolveCodexAccountKind: (home) => resolveStructuredCodexAccountKind(home, getSettings()),
    bindClaudeRateLimits: (home, accountId) =>
      host.accounts.usageRateLimits()?.bindClaudeRateLimits(home, accountId),
    resolveAgentAccountHome: (agent) => structuredAccountHomes.resolve(agent, 'catalog'),
    ...(prepareCodexCatalogProbeHome ? { prepareCodexCatalogProbeHome } : {})
  }
}
