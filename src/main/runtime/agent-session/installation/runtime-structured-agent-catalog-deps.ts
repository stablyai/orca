import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeConstructionBindings as HostBindings } from '../../construction/runtime-construction-dependencies'
import type { ResolvedWorktree } from '../../workspaces/catalog/runtime-worktree-path-identity'
import type { OrcaRuntimeWithGetStructuredAgentSessionCreateSupport } from '../../session-tabs/chat/structured-session-create-support'
import { resolveStructuredCodexAccountKind } from '../environment/structured-agent-account-home'
import { nativeChatShellEnvironmentPolicy } from '../../../../shared/native-chat/settings/native-chat-shell-environment'
import { claudeStructuredAuthPolicyForSettings } from '../../../claude-accounts/runtime-auth/claude-structured-auth-policy'
import { resolveStructuredAgentCommandAsync } from '../../../native-chat/agent-launch/structured-agent-command-resolution'
import { structuredAgentConfiguredArgs } from '../../../native-chat/agent-launch/structured-agent-configured-args'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { isTuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent-config'
import type {
  structuredAgentLaunchEnv,
  StructuredAgentLaunchEnvSettings
} from '../environment/structured-agent-launch-env'
import type { RuntimeAccountController } from '../environment/runtime-account-controller'
import type { StructuredAgentModelCatalogDeps } from './structured-agent-runtime-registration-types'
import type { StructuredAgentSessionRuntimeDeps } from './structured-agent-session-runtime-contract'

type CreateSupport = OrcaRuntimeWithGetStructuredAgentSessionCreateSupport

/** The host surface the catalog dependencies read, as pre-bound callbacks. */
export type RuntimeStructuredAgentCatalogHost = {
  getSettings(): ReturnType<RuntimeStore['getSettings']>
  resolveRuntimeFileTarget(worktreeSelector: string): Promise<{
    worktree: ResolvedWorktree
    executionHostId: ExecutionHostId
  }>
  structuredAgentLaunchEnv(
    agent: StructuredAgentId,
    settings: Partial<StructuredAgentLaunchEnvSettings>
  ): ReturnType<typeof structuredAgentLaunchEnv>
  usageRateLimits(): ReturnType<RuntimeAccountController['usageRateLimits']>
  resolveAgentAccountHome(
    ...args: Parameters<CreateSupport['resolveStructuredAgentAccountHome']>
  ): ReturnType<CreateSupport['resolveStructuredAgentAccountHome']>
  prepareCodexCatalogProbeHomeFn: HostBindings['prepareCodexCatalogProbeHome'] | null
}

export function structuredAgentCatalogDependencies(
  host: RuntimeStructuredAgentCatalogHost
): StructuredAgentModelCatalogDeps &
  Pick<StructuredAgentSessionRuntimeDeps, 'bindClaudeRateLimits'> {
  return {
    stateDirectory: getProfileUserDataPath(),
    // Resolve plain folder workspaces as well as git worktrees (using TaskFolder root for multi-repo workspaces).
    resolveWorkspacePath: async (workspaceId) => {
      const resolved = await host.resolveRuntimeFileTarget(`id:${workspaceId}`)
      return resolved.worktree.taskFolderRoot ?? resolved.worktree.path
    },
    resolveClaudeCommand: (options) =>
      resolveStructuredAgentCommandAsync('claude', host.getSettings(), options),
    resolveCodexCommand: (options) =>
      resolveStructuredAgentCommandAsync('codex', host.getSettings(), options),
    resolveLaunchArgs: (agent) => structuredAgentConfiguredArgs(agent, host.getSettings()),
    resolveShellEnvironmentPolicy: () => nativeChatShellEnvironmentPolicy(host.getSettings()),
    resolveClaudeAuthPolicy: () => claudeStructuredAuthPolicyForSettings(host.getSettings()),
    resolveAgentLaunchEnv: (agent) =>
      isTuiAgent(agent) ? host.structuredAgentLaunchEnv(agent, host.getSettings()) : {},
    resolveAgentCommandSettings: () => host.getSettings(),
    resolveZcodeChatPlanSite: () => host.getSettings().zcodePlanSite,
    resolveCodexAccountKind: (home) => resolveStructuredCodexAccountKind(home, host.getSettings()),
    bindClaudeRateLimits: (home, accountId) =>
      host.usageRateLimits()?.bindClaudeRateLimits(home, accountId),
    resolveAgentAccountHome: (agent) => host.resolveAgentAccountHome(agent, 'catalog'),
    ...(host.prepareCodexCatalogProbeHomeFn
      ? { prepareCodexCatalogProbeHome: host.prepareCodexCatalogProbeHomeFn }
      : {})
  }
}
