import { CLAUDE_STRUCTURED_AGENT } from '../../../claude/structured/claude-structured-agent-definition'
import { defaultClaudeConfigDir } from '../../../claude/structured/launch/claude-config-dir-pin'
import { claudeCopyAccountEnv } from '../../../claude-accounts/profiles/routing/claude-copy-account-env'
import { agentCopyForAgent } from '#shared/agent-launch/catalog/agent-copy-id'
import { applyAgentCopyById, findAgentCopy } from '#shared/agent-launch/catalog/agent-copies'
import * as codexLaunch from '../../../codex-accounts/runtime-home/routing/named-codex-launch-home'
import type { TargetAccount } from '../../agent-session/launch/structured-agent-account-route'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import { structuredAgentConfiguredArgs } from '../../../native-chat/agent-launch/structured-agent-configured-args'
import { structuredChatWorkspaceTrustDecision } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import * as accountHome from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import * as codexAccount from '../../../codex/structured/launch/codex-structured-launch-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { RuntimeConstructionDependencies } from '../../construction/runtime-construction-dependencies'
import type { RuntimeAccountController } from '../../agent-session/environment/runtime-account-controller'
import type { StructuredAgentLaunchEnvSettings } from '../../agent-session/environment/structured-agent-launch-env'
import type { StructuredAgentAccountHomeRequest } from '../../agent-session/installation/structured-agent-runtime-registration-types'

type AgentSessionAccountHome = accountHome.AgentSessionAccountHome

export type StructuredAgentAccountHomesHost = {
  getAccounts(): Pick<
    RuntimeAccountController,
    'getClaudeConfigDirectory' | 'prepareHostAgentLaunch'
  >
  getCodexLaunchPreparer(): NonNullable<
    RuntimeConstructionDependencies['prepareCodexStructuredLaunch']
  > | null
  getCodexLaunchHomeReader(): NonNullable<
    RuntimeConstructionDependencies['resolveCodexStructuredLaunchHome']
  > | null
  requireStore(): RuntimeStore
  launchEnv(
    agent: StructuredAgentId,
    settings: Partial<StructuredAgentLaunchEnvSettings>
  ): Record<string, string>
  resolveWorktreePath(selector: string): Promise<string>
}

/** Which account home a structured chat of this host launches, reads or lists models under. */
export class StructuredAgentAccountHomes {
  constructor(private readonly host: StructuredAgentAccountHomesHost) {}

  private launchEnv(agent: StructuredAgentId, agentCopy?: string) {
    const settings = this.host.requireStore().getSettings()
    return this.host.launchEnv(
      agent,
      applyAgentCopyById(settings, agentCopyForAgent(agentCopy, agent))
    )
  }

  /** Resolve account home through this host's agent registration; null means unregistered and create refuses. */
  resolverFor(
    agent: StructuredAgentId,
    worktree: string,
    purpose: 'launch' | 'read' | 'identity' | 'catalog',
    hostLaunchDirectory?: string,
    accountFence?: AgentSessionAccountHome,
    named?: codexLaunch.NamedPreparation
  ) {
    const registration = structuredAgentRuntimeMetadata(agent)
    if (!registration) {
      return null
    }
    return async (
      {
        launchEnv,
        location,
        agentCopy
      }: { agentCopy?: string } & Pick<StructuredAgentAccountHomeRequest, 'launchEnv'> &
        Partial<Pick<StructuredAgentAccountHomeRequest, 'location'>>,
      permissionMode?: string
    ) => {
      if (agent === 'claude' && agentCopy) {
        const copy = findAgentCopy(this.host.requireStore().getSettings(), agentCopy)
        const env = copy?.agent === agent && claudeCopyAccountEnv(copy.env, undefined)
        if (env) {
          return accountHome.agentSessionAccountHome(
            CLAUDE_STRUCTURED_AGENT,
            defaultClaudeConfigDir(env)
          )
        }
      }
      return registration.resolveAccountHome(
        {
          launchEnv,
          location: location ?? null,
          purpose,
          ...(accountFence ? { accountFence } : {}),
          ...(permissionMode ? { permissionMode } : {}),
          workspacePath:
            purpose === 'launch'
              ? async () => hostLaunchDirectory ?? (await this.host.resolveWorktreePath(worktree))
              : null
        },
        {
          getClaudeConfigDirectory: (target) =>
            this.host.getAccounts().getClaudeConfigDirectory(target),
          prepareCodexLaunchHome: codexAccount.fencedCodexLaunchPreparer(
            this.host.getCodexLaunchPreparer(),
            agent === 'codex' ? accountFence : undefined,
            named
          ),
          readCodexLaunchHome: this.host.getCodexLaunchHomeReader(),
          workspaceTrustSettings: () => this.host.requireStore().getSettings(),
          workspaceTrustRepoDecision: (launchLocation) =>
            structuredChatWorkspaceTrustDecision(launchLocation, this.host.requireStore()),
          // The chat host's own state root (ensureStructuredAgentSessionHost).
          stateDirectory: getProfileUserDataPath(),
          hostLaunchEnvironment: (agent) =>
            resolveHostStructuredAgentLaunchEnvironment(
              agent,
              this.host.requireStore().getSettings()
            ),
          launchArgs: (agent) =>
            structuredAgentConfiguredArgs(agent, this.host.requireStore().getSettings()),
          hostSettings: () => this.host.requireStore().getSettings()
        }
      )
    }
  }

  /** The account home a start of this chat would launch under now, read without side effects; null
   *  for an agent whose chats keep the account they were created on. `identity` names it before its
   *  folder exists; the default read checks availability. */
  async resolveForRecord(
    record: AgentSessionRecord,
    purpose: 'read' | 'identity' = 'read'
  ): Promise<AgentSessionAccountHome | null> {
    const { provider, location } = record
    const metadata = structuredAgentRuntimeMetadata(provider)
    // A chat with no conversation yet starts wherever the selection now points (its catalog read).
    const beforeFirstTurn =
      metadata?.followsSelectionBeforeFirstTurn === true && record.providerHandleChain.length === 0
    if (!metadata) {
      return null
    }
    const launchEnv = this.launchEnv(provider, record.agentCopy)
    if (!beforeFirstTurn && !(await metadata.launchFollowsSelection?.(launchEnv))) {
      return null
    }
    const read = this.resolverFor(provider, '', beforeFirstTurn ? 'catalog' : purpose)
    return (await read?.({ launchEnv, location, agentCopy: record.agentCopy })) ?? null
  }

  /** This desktop selects the real System Default for Codex now: no managed account, and the
   *  installed read-only route keeps ~/.codex under the current launch overlay. Only a synchronous
   *  answer counts; any doubt is false. */
  codexSystemDefaultSelected(): boolean {
    const read = this.host.getCodexLaunchHomeReader()
    if (!read || process.versions.electron === undefined) {
      return false
    }
    const settings = this.host.requireStore().getSettings()
    if (normalizeCodexRuntimeSelection(settings).host !== null) {
      return false
    }
    try {
      const home = read({ launchEnv: this.host.launchEnv('codex', settings) })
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
  async prepareForRecord(
    record: AgentSessionRecord,
    directory: string,
    fence?: AgentSessionAccountHome,
    targetAccount?: TargetAccount
  ): Promise<AgentSessionAccountHome | codexAccount.CodexPreparedLaunchAccount | null> {
    const { provider, location } = record
    const metadata = structuredAgentRuntimeMetadata(provider)
    const overlay = this.launchEnv(provider, record.agentCopy)
    if (!(await metadata?.launchFollowsSelection?.(overlay))) {
      return null
    }
    const named = codexLaunch.namedPreparation(record, targetAccount)
    const prepare = this.resolverFor(provider, '', 'launch', directory, fence, named)
    if (!fence && !named) {
      await this.host.getAccounts().prepareHostAgentLaunch(provider)
    }
    const hostIdBefore =
      provider === 'codex' && location.wslDistro === null
        ? normalizeCodexRuntimeSelection(this.host.requireStore().getSettings()).host
        : undefined
    const launchEnv = this.launchEnv(provider, record.agentCopy)
    const home =
      (await prepare?.({
        launchEnv,
        location,
        agentCopy: targetAccount ? undefined : record.agentCopy
      })) ?? null
    if (named) {
      return named.prepared(home)
    }
    if (!home || hostIdBefore === undefined || !accountHome.isLegacyAgentSessionAccountHome(home)) {
      return home
    }
    const settings = this.host.requireStore().getSettings()
    return codexAccount.classifyPreparedCodexLaunchAccount(home, hostIdBefore, settings)
  }

  // Codex prepares its selected account on launch, so a switch only reads it.
  readonly resolveForSwitch: accountHome.SwitchAccountHomeResolver = (
    agent,
    record,
    permissionMode
  ) =>
    this.resolve(agent, agent === 'codex' ? 'read' : 'launch', {
      agentCopy: record.agentCopy,
      worktree: `id:${record.location.workspaceId}`,
      location: record.location,
      launchDirectory: record.launchDirectory,
      ...(permissionMode ? { permissionMode } : {})
    })

  /** Resolve account home through this host's agent registration when reading catalogs or switching harnesses. */
  async resolve(
    agent: StructuredAgentId,
    purpose: 'read' | 'catalog' | 'launch' = 'read',
    scope?: {
      agentCopy?: string
      worktree?: string
      location?: AgentSessionRecord['location'] | null
      launchDirectory?: string
      /** ACP agents pick their backend by it, as chat creation does. */
      permissionMode?: string
    }
  ): Promise<AgentSessionAccountHome> {
    const resolveAccountHome = this.resolverFor(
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
    await this.host.getAccounts().prepareHostAgentLaunch(purpose === 'launch' ? agent : null)
    const launchEnv = this.launchEnv(agent, scope?.agentCopy)
    return resolveAccountHome(
      { launchEnv, location: scope?.location ?? null, agentCopy: scope?.agentCopy },
      scope?.permissionMode
    )
  }
}
