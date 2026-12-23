import * as codexLaunch from '../../../codex-accounts/runtime-home/routing/named-codex-launch-home'
import type { TargetAccount } from '../../agent-session/launch/structured-agent-account-route'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import { structuredAgentConfiguredArgs } from '../../../native-chat/agent-launch/structured-agent-configured-args'
import { structuredChatWorkspaceTrustDecision } from '../../../agent-launch/trust/agent-workspace-trust-spawn'
import { OrcaRuntimeWithStructuredSessionCliWriterHost } from './structured-session-cli-writer-host'
import * as accountHome from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
type AgentSessionAccountHome = accountHome.AgentSessionAccountHome
import * as codexAccount from '../../../codex/structured/launch/codex-structured-launch-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import { normalizeRuntimePathForComparison } from '../../../../shared/file-access/cross-platform-path'
import { normalizeCodexRuntimeSelection } from '../../../codex-accounts/account-management/runtime-selection'
import { getCompatibleSelectedCodexHomePath } from '../../../ipc/pty/host-env/codex-home'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'

export abstract class OrcaRuntimeWithStructuredSessionAccountHome extends OrcaRuntimeWithStructuredSessionCliWriterHost {
  // Single-flight and memoized per host Codex selection so concurrent/repeated non-Codex spawns prepare once.
  private preparedNonCodexChatCodexHome: {
    key: string
    generation: number
    home: string
  } | null = null
  private pendingNonCodexChatCodexHome: {
    key: string
    generation: number
    promise: Promise<{ matched: boolean; home: string | null }>
  } | null = null
  private codexSelectionGeneration = 0
  private codexSelectionGenerationWatched = false
  private lastObservedCodexSelectionKey: string | null = null

  /** Resolve account home through this host's agent registration; null means unregistered and create refuses. */
  protected structuredAgentAccountHomeResolver(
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
    return async ({ launchEnv, location }, permissionMode?: string) =>
      registration.resolveAccountHome(
        {
          launchEnv,
          location: location ?? null,
          purpose,
          ...(accountFence ? { accountFence } : {}),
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
          prepareCodexLaunchHome: codexAccount.fencedCodexLaunchPreparer(
            this.prepareCodexStructuredLaunchFn,
            agent === 'codex' ? accountFence : undefined,
            named
          ),
          readCodexLaunchHome: this.resolveCodexStructuredLaunchHomeFn,
          workspaceTrustSettings: () => this.requireStore().getSettings(),
          workspaceTrustRepoDecision: (launchLocation) =>
            structuredChatWorkspaceTrustDecision(launchLocation, this.requireStore()),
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
    directory: string,
    fence?: AgentSessionAccountHome,
    targetAccount?: TargetAccount
  ): Promise<AgentSessionAccountHome | codexAccount.CodexPreparedLaunchAccount | null> {
    const { provider, location } = record
    if (!structuredAgentRuntimeMetadata(provider)?.launchFollowsSelection?.()) {
      return null
    }
    const named = codexLaunch.namedPreparation(record, targetAccount)
    const resolve = this.structuredAgentAccountHomeResolver
    const prepare = resolve.call(this, provider, '', 'launch', directory, fence, named)
    if (!fence && !named) {
      await this.accounts.prepareHostAgentLaunch(provider)
    }
    const hostIdBefore =
      provider === 'codex' && location.wslDistro === null
        ? normalizeCodexRuntimeSelection(this.requireStore().getSettings()).host
        : undefined
    const launchEnv = this.structuredAgentLaunchEnv(provider, this.requireStore().getSettings())
    const home = (await prepare?.({ launchEnv, location })) ?? null
    if (named) {
      return named.prepared(home)
    }
    if (!home || hostIdBefore === undefined || !accountHome.isLegacyAgentSessionAccountHome(home)) {
      return home
    }
    const settings = this.requireStore().getSettings()
    return codexAccount.classifyPreparedCodexLaunchAccount(home, hostIdBefore, settings)
  }

  /** Prepare the host's selected managed Codex account home for a non-Codex chat; null leaves CODEX_HOME untouched. */
  async prepareSelectedCodexHomeForChat(): Promise<string | null> {
    if (this.prepareCodexStructuredLaunchFn) {
      const prepare = this.prepareCodexStructuredLaunchFn
      const readSelection = (): { key: string; homePath: string } | null => {
        const settings = this.requireStore().getSettings()
        const hostAccountId = normalizeCodexRuntimeSelection(settings).host
        if (hostAccountId === null) {
          return null
        }
        const homePath =
          settings.codexManagedAccounts
            ?.find((account) => account.id === hostAccountId)
            ?.managedHomePath?.trim() ?? ''
        return { key: `${hostAccountId}\0${homePath}`, homePath }
      }
      if (!this.codexSelectionGenerationWatched) {
        this.codexSelectionGenerationWatched = true
        this.lastObservedCodexSelectionKey = readSelection()?.key ?? null
        this.requireStore().onSettingsChanged?.((updates) => {
          if (
            'activeCodexManagedAccountId' in updates ||
            'activeCodexManagedAccountIdsByRuntime' in updates ||
            'codexManagedAccounts' in updates
          ) {
            const nextKey = readSelection()?.key ?? null
            if (nextKey !== this.lastObservedCodexSelectionKey) {
              this.lastObservedCodexSelectionKey = nextKey
              this.codexSelectionGeneration += 1
              this.preparedNonCodexChatCodexHome = null
            }
          }
        })
      }
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const selection = readSelection()
        const generation = this.codexSelectionGeneration
        this.lastObservedCodexSelectionKey = selection?.key ?? null
        if (selection === null) {
          this.preparedNonCodexChatCodexHome = null
          return null
        }
        const { key } = selection
        if (
          this.preparedNonCodexChatCodexHome?.key === key &&
          this.preparedNonCodexChatCodexHome.generation === generation
        ) {
          return this.preparedNonCodexChatCodexHome.home
        }
        this.preparedNonCodexChatCodexHome = null
        if (
          this.pendingNonCodexChatCodexHome?.key === key &&
          this.pendingNonCodexChatCodexHome.generation === generation
        ) {
          const result = await this.pendingNonCodexChatCodexHome.promise
          if (
            result.matched &&
            this.codexSelectionGeneration === generation &&
            readSelection()?.key === key
          ) {
            return result.home
          }
          continue
        }
        const work = (async (): Promise<{ matched: boolean; home: string | null }> => {
          const home = await prepare({ launchEnv: {}, pollWindowsSandboxMarker: false })
          const current = readSelection()
          if (this.codexSelectionGeneration !== generation || current?.key !== key) {
            return { matched: false, home: null }
          }
          const compatible = getCompatibleSelectedCodexHomePath(
            { runtime: 'host' },
            home?.trim() || null
          )
          if (!compatible) {
            return { matched: true, home: null }
          }
          // Reject a home that belongs to another account (e.g. an A -> B -> A switch mid-prep).
          let resolvedExpected: string | null = null
          if (this.resolveCodexStructuredLaunchHomeFn) {
            try {
              resolvedExpected =
                (await this.resolveCodexStructuredLaunchHomeFn({ launchEnv: {} }))?.trim() || null
            } catch {
              resolvedExpected = null
            }
          }
          const expectedHome = resolvedExpected ?? (current.homePath || null)
          if (
            expectedHome &&
            normalizeRuntimePathForComparison(compatible) !==
              normalizeRuntimePathForComparison(expectedHome)
          ) {
            return { matched: false, home: null }
          }
          if (this.codexSelectionGeneration !== generation || readSelection()?.key !== key) {
            return { matched: false, home: null }
          }
          this.preparedNonCodexChatCodexHome = { key, generation, home: compatible }
          return { matched: true, home: compatible }
        })()
        const entry = { key, generation, promise: work }
        this.pendingNonCodexChatCodexHome = entry
        try {
          const result = await work
          if (
            result.matched &&
            this.codexSelectionGeneration === generation &&
            readSelection()?.key === key
          ) {
            return result.home
          }
        } finally {
          if (this.pendingNonCodexChatCodexHome === entry) {
            this.pendingNonCodexChatCodexHome = null
          }
        }
      }
      return null
    }
    // A WSL guest host has no local account services; its desktop pushes the distro's selected home.
    await this.accounts.prepareHostAgentLaunch(null)
    const pushed = this.accounts.hostLaunchEnvFor(null).CODEX_HOME?.trim()
    return pushed ? getCompatibleSelectedCodexHomePath({ runtime: 'host' }, pushed) : null
  }

  /** Resolve the login without preparing a workspace, trusting a repository or starting a chat. */
  blindReviewDependencies() {
    return {
      ...this.structuredAgentCatalogDependencies(),
      resolveAgentAccountHome: (agent: StructuredAgentId) =>
        this.resolveStructuredAgentAccountHome(agent, agent === 'claude' ? 'identity' : 'catalog')
    }
  }

  /** Resolve account home through this host's agent registration when reading catalogs or switching harnesses. */
  async resolveStructuredAgentAccountHome(
    agent: StructuredAgentId,
    purpose: 'read' | 'catalog' | 'launch' | 'identity' = 'read',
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
