import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import { structuredAgentConfiguredArgs } from '../../../native-chat/agent-launch/structured-agent-configured-args'
import { agentWorkspaceTrustDecisionForWorkspace } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import { OrcaRuntimeWithStructuredSessionCliWriterHost } from './structured-session-cli-writer-host'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { workerSessionAccountId } from '../../orchestration/terminal-authority/structured-sessions/worker-session-account-pin'

export abstract class OrcaRuntimeWithStructuredSessionAccountHome extends OrcaRuntimeWithStructuredSessionCliWriterHost {
  /** Resolve account home through this host's agent registration; null means unregistered and create refuses. */
  protected structuredAgentAccountHomeResolver(
    agent: StructuredAgentId,
    worktree: string,
    purpose: 'launch' | 'read' | 'identity' | 'catalog',
    hostLaunchDirectory?: string,
    pinnedHome?: AgentSessionAccountHome
  ) {
    if (pinnedHome) {
      return async () => pinnedHome
    }
    const registration = structuredAgentRuntimeMetadata(agent)
    if (!registration) {
      return null
    }
    return async ({ launchEnv, location }, permissionMode?: string) =>
      registration.resolveAccountHome(
        {
          launchEnv,
          location: location ?? null,
          purpose,
          ...(permissionMode ? { permissionMode } : {}),
          workspacePath:
            purpose === 'launch'
              ? async () =>
                  hostLaunchDirectory ??
                  (await this.resolveRuntimeFileTarget(worktree)).worktree.path
              : null
        },
        {
          getClaudeConfigDirectory: (target) => this.accounts.getClaudeConfigDirectory(target),
          prepareCodexLaunchHome: this.prepareCodexStructuredLaunchFn,
          readCodexLaunchHome: this.resolveCodexStructuredLaunchHomeFn,
          workspaceTrustSettings: () => this.requireStore().getSettings(),
          workspaceTrustRepoDecision: (launchLocation) =>
            launchLocation?.workspaceKind === 'folder'
              ? undefined
              : agentWorkspaceTrustDecisionForWorkspace(
                  launchLocation?.workspaceId,
                  this.requireStore()
                ),
          // The chat host's own state root (ensureStructuredAgentSessionHost).
          stateDirectory: getProfileUserDataPath(),
          hostLaunchEnvironment: (agent) =>
            resolveHostStructuredAgentLaunchEnvironment(agent, this.requireStore().getSettings()),
          launchArgs: (agent) =>
            structuredAgentConfiguredArgs(agent, this.requireStore().getSettings()),
          hostSettings: () => this.requireStore().getSettings()
        }
      )
  }

  /** The account home a start of this chat would launch under now, read without side effects; null
   *  for an agent whose chats keep the account they were created on. `identity` names it before its
   *  folder exists; the default read checks availability. */
  async resolveStructuredAgentLaunchAccountHome(
    record: AgentSessionRecord,
    purpose: 'read' | 'identity' = 'read'
  ): Promise<AgentSessionAccountHome | null> {
    const { provider, location } = record
    if (workerSessionAccountId(record.sessionId, this.getOrchestrationDbIfAvailable())) {
      return record.accountHome
    }
    const metadata = structuredAgentRuntimeMetadata(provider)
    // A chat with no conversation yet starts wherever the selection now points (its catalog read).
    const beforeFirstTurn =
      metadata?.followsSelectionBeforeFirstTurn === true && record.providerHandleChain.length === 0
    if (!metadata?.launchFollowsSelection?.() && !beforeFirstTurn) {
      return null
    }
    const read = this.structuredAgentAccountHomeResolver(
      provider,
      '',
      beforeFirstTurn ? 'catalog' : purpose
    )
    const launchEnv = this.structuredAgentLaunchEnv(provider, this.requireStore().getSettings())
    return (await read?.({ launchEnv, location })) ?? null
  }

  /** This desktop selects the real System Default for Codex now: no managed account, and the
   *  installed read-only route keeps ~/.codex under the current launch overlay. Only a synchronous
   *  answer counts; any doubt is false. */
  codexSystemDefaultHomeSelected(): boolean {
    const read = this.resolveCodexStructuredLaunchHomeFn
    if (!read || process.versions.electron === undefined) {
      return false
    }
    const settings = this.requireStore().getSettings()
    if (normalizeCodexRuntimeSelection(settings).host !== null) {
      return false
    }
    try {
      const home = read({ launchEnv: this.structuredAgentLaunchEnv('codex', settings) })
      if (home instanceof Promise) {
        home.catch(() => {})
        return false
      }
      return home === null
    } catch {
      return false
    }
  }

  /** The same account, prepared for a start in `launchDirectory` as a create prepares it. */
  async prepareStructuredAgentLaunchAccountHome(
    record: AgentSessionRecord,
    launchDirectory: string
  ): Promise<AgentSessionAccountHome | null> {
    const { provider, location } = record
    if (workerSessionAccountId(record.sessionId, this.getOrchestrationDbIfAvailable())) {
      return record.accountHome
    }
    if (!structuredAgentRuntimeMetadata(provider)?.launchFollowsSelection?.()) {
      return null
    }
    const prepare = this.structuredAgentAccountHomeResolver(provider, '', 'launch', launchDirectory)
    await this.accounts.prepareHostAgentLaunch(provider)
    const launchEnv = this.structuredAgentLaunchEnv(provider, this.requireStore().getSettings())
    return (await prepare?.({ launchEnv, location })) ?? null
  }

  /** Resolve account home through this host's agent registration when reading catalogs or switching harnesses. */
  async resolveStructuredAgentAccountHome(
    agent: StructuredAgentId,
    purpose: 'read' | 'catalog' | 'launch' = 'read',
    scope?: {
      worktree?: string
      location?: AgentSessionRecord['location'] | null
      launchDirectory?: string
      /** ACP agents pick their backend by it, as chat creation does. */
      permissionMode?: string
    }
  ): Promise<AgentSessionAccountHome> {
    const resolveAccountHome = this.structuredAgentAccountHomeResolver(
      agent,
      scope?.worktree ?? '',
      purpose,
      scope?.launchDirectory
    )
    if (!resolveAccountHome) {
      throw agentSessionRefusalError('structured_agent_session_unsupported', {
        reason: 'hostUnsupported'
      })
    }
    // Read and catalog lookups still await the initial host account push (null = no agent prep).
    await this.accounts.prepareHostAgentLaunch(purpose === 'launch' ? agent : null)
    const launchEnv = this.structuredAgentLaunchEnv(agent, this.requireStore().getSettings())
    return resolveAccountHome(
      { launchEnv, location: scope?.location ?? null },
      scope?.permissionMode
    )
  }
}
