import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import {
  AGENT_CHAT_PERMISSION_MODE_OPTION_ID,
  newChatPermissionModeForAgentSettings
} from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { hasTypedAgentPermission } from '#shared/agent-launch/permissions/tui-agent-permission-choice'
import type {
  AgentPermissionScopeOrigin,
  AgentPermissionScopeTarget
} from '#shared/agent-launch/permissions/agent-permission-scopes'
import {
  resolveHostStartupPermissionCwdAsync,
  resolveScopedAgentPermissionOnHost
} from '../../../agent-launch/resolve-scoped-agent-permission'
import { resolveWorktreeHostRouting } from '../../workspaces/catalog/worktree-launch-host-repo'
import { agentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { structuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { Repo } from '#shared/repository/repo-types'
import { isFloatingWorkspaceSelector } from '#shared/workspace/identity/floating-workspace-worktree'
import { folderIdOfSelector } from '#shared/workspace/identity/workspace-scope'
import type { AgentSessionAttachParams } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { resolveStructuredAgentSessionForkIntent } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-fork-intent'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  captureStructuredAgentCliSource,
  structuredAgentCliSourceFromEvidence,
  type StructuredAgentCliSourceRoute
} from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import { isLocalBotHomeDirectory } from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import {
  requireRegisteredStructuredAgent,
  structuredAgentRuntimeMetadata
} from '../../agent-session/installation/structured-agent-runtime-metadata'
import type { StructuredChatHost } from './structured-chat-host-contract'
import {
  structuredAgentCreateSupportAt,
  type StructuredAgentCreateSupportOptions
} from '../../agent-session/launch/structured-agent-create-support-at'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import {
  requireUnownedStructuredAgentSessionAdoption,
  resolveCommittedStructuredAgentSessionAdoptionIntent,
  resolveStructuredAgentSessionAdoptionForCreate,
  structuredAgentSessionAdoptAttach,
  type StructuredAgentSessionCreateIntentInput
} from '../../agent-session/ownership/structured-agent-session-create-adoption'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { StructuredAgentAccountHomes } from './structured-session-account-home'
import type { StructuredSessionCliWriterGuard } from './structured-session-cli-writer-guard'
import type { StructuredSessionLocations } from './structured-session-locations'

export type StructuredSessionCreatesHost = {
  readonly workspaces: {
    readonly locations: StructuredSessionLocations
    requireStore(): RuntimeStore
    resolveFileTarget(selector: string): Promise<{
      worktree: { id: string; repoId: string; path: string; connectionId?: string | null }
    }>
    resolveRepo(selector: string): Promise<Repo>
  }
  readonly accounts: {
    readonly homes: StructuredAgentAccountHomes
    prepareLaunch(agent: StructuredAgentId): Promise<unknown>
    launchEnv: StructuredChatHost['structuredAgentLaunchEnv']
  }
  readonly cliWriterGuard: StructuredSessionCliWriterGuard
  readonly cliSources: {
    rows: Parameters<typeof captureStructuredAgentCliSource>[0]
    routeOf(source: { workspaceId: string; paneKey: string }): StructuredAgentCliSourceRoute
  }
  getCodexResumePreparer(): NonNullable<
    Parameters<typeof resolveStructuredAgentSessionAdoptionForCreate>[0]['prepareCodexResume']
  > | null
}

/** What a new chat runs: whether it can start in a place, on which account, and from what conversation. */
export class StructuredSessionCreates {
  constructor(private readonly host: StructuredSessionCreatesHost) {}

  /** A workspace, or a repo a workspace is about to be created in, which runs where the repo does. */
  async support(
    place: string | { repo: string },
    agent: StructuredAgentId,
    options?: StructuredAgentCreateSupportOptions
  ): ReturnType<typeof structuredAgentCreateSupportAt> {
    const accountHome = () => this.host.accounts.homes.resolve(agent, 'read')
    const at = { ...options, agent, runtime: this.host.workspaces, accountHome }
    if (typeof place === 'string') {
      const target = () => this.host.workspaces.resolveFileTarget(place)
      const location = await this.host.workspaces.locations.resolve(place)
      return structuredAgentCreateSupportAt({
        ...at,
        location,
        workspacePath: async () => (await target()).worktree.path
      })
    }
    const repo = await this.host.workspaces.resolveRepo(place.repo)
    const location = this.host.workspaces.locations.ofRepo(repo)
    return structuredAgentCreateSupportAt({ ...at, location, workspacePath: async () => repo.path })
  }

  /** Share new-chat selection between create and createSupport so client pickers show what create will run. */
  launchSeedOptions(
    agent: StructuredAgentId,
    source: 'chat' | 'configured' = 'configured'
  ): Record<string, string> | undefined {
    return structuredLaunchSeedOptions(
      this.host.workspaces.requireStore().getSettings(),
      agent,
      source
    )
  }

  private async resolveWorkspacePermissionScope(
    worktreeSelector: string,
    overrideCwd?: string
  ): Promise<{ scope: AgentPermissionScopeTarget; isRemoteFs: boolean } | null> {
    const store = this.host.workspaces.requireStore()
    try {
      const target = await this.host.workspaces.resolveFileTarget(worktreeSelector)
      const routing = resolveWorktreeHostRouting(store.getRepos(), target.worktree)
      const repo = routing.kind === 'resolved' ? routing.repo : null
      const isRemoteFs = Boolean(target.worktree.connectionId)
      const cwd = await resolveHostStartupPermissionCwdAsync(
        target.worktree.path,
        overrideCwd,
        isRemoteFs
      )
      return {
        scope: {
          projectId: repo?.id,
          projectRootPath: repo?.path,
          projectName: repo?.displayName,
          cwd,
          platform: process.platform
        },
        isRemoteFs
      }
    } catch {
      if (worktreeSelector.startsWith('path:')) {
        try {
          const repo = await this.host.workspaces.resolveRepo(worktreeSelector)
          const isRemoteFs = Boolean(repo.connectionId)
          const cwd = await resolveHostStartupPermissionCwdAsync(repo.path, overrideCwd, isRemoteFs)
          return {
            scope: {
              projectId: repo.id,
              projectRootPath: repo.path,
              projectName: repo.displayName,
              cwd,
              platform: process.platform
            },
            isRemoteFs
          }
        } catch {
          return null
        }
      }
      return null
    }
  }

  /** Resolves new-chat seed options with host realpath-safe per-project / per-folder permissions. */
  async launchSeedForWorkspace(
    worktreeSelector: string,
    agent: StructuredAgentId,
    source: 'chat' | 'configured' = 'configured',
    options?: { resumeFrom?: boolean; overrideCwd?: string }
  ): Promise<{
    seedOptions: Record<string, string> | undefined
    permissionOrigin?: AgentPermissionScopeOrigin
  }> {
    const rawSettings = this.host.workspaces.requireStore().getSettings()
    const settings = options?.resumeFrom
      ? { ...rawSettings, agentLaunchChoices: undefined }
      : rawSettings
    const baseSeed = structuredLaunchSeedOptions(settings, agent, source)
    if (!hasTypedAgentPermission(settings)) {
      return { seedOptions: baseSeed }
    }
    const targetScope = await this.resolveWorkspacePermissionScope(
      worktreeSelector,
      options?.overrideCwd
    )
    if (!targetScope) {
      return { seedOptions: baseSeed }
    }
    const resolved = await resolveScopedAgentPermissionOnHost(agent, settings, targetScope.scope, {
      isRemoteFs: targetScope.isRemoteFs
    })
    const scopedChatMode = newChatPermissionModeForAgentSettings(agent, resolved.choice, settings)
    if (scopedChatMode) {
      return {
        seedOptions: { ...baseSeed, [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: scopedChatMode },
        ...(resolved.scopeOrigin ? { permissionOrigin: resolved.scopeOrigin } : {})
      }
    }
    // Never retain a broader global permission seed when scoped resolution produced no supported mode.
    if (baseSeed && AGENT_CHAT_PERMISSION_MODE_OPTION_ID in baseSeed) {
      const { [AGENT_CHAT_PERMISSION_MODE_OPTION_ID]: _dropped, ...rest } = baseSeed
      return { seedOptions: Object.keys(rest).length > 0 ? rest : undefined }
    }
    return { seedOptions: baseSeed }
  }

  async resolveIntent(
    input: StructuredAgentSessionCreateIntentInput
  ): Promise<AgentSessionAttachParams & { hostLaunchDirectory?: string }> {
    if (input.resumeFrom) {
      const { providerSessionId } = input.resumeFrom
      try {
        requireUnownedStructuredAgentSessionAdoption({
          host: getStructuredAgentSessionHost(),
          agent: input.agent,
          providerSessionId,
          selfSessionId: input.envelope.sessionId
        })
      } catch (ownerConflict) {
        // Refuse transfer from a live terminal or the chat's first send starts a second writer.
        await this.host.cliWriterGuard.assertResumeWritersExited(input.agent, input.resumeFrom)
        throw ownerConflict
      }
    }
    const structuredAgentCliSourceEvidence =
      input.structuredAgentCliSourceEvidence ??
      (input.resumeFrom?.cliSource
        ? captureStructuredAgentCliSource(
            () => this.host.cliSources.rows(),
            input.resumeFrom.cliSource,
            (source) => this.host.cliSources.routeOf(source)
          )
        : undefined)
    const botFolderId = folderIdOfSelector(input.worktree)
    const botFolder = botFolderId
      ? this.host.workspaces.requireStore().getFolderWorkspace(botFolderId)
      : undefined
    const botHomeFolder = botFolder && !botFolder.connectionId ? botFolder.folderPath : undefined
    const hostLaunchDirectory = isFloatingWorkspaceSelector(input.worktree)
      ? (await this.host.workspaces.resolveFileTarget(input.worktree)).worktree.path
      : isLocalBotHomeDirectory(botHomeFolder)
        ? botHomeFolder
        : undefined
    // A fork runs where its source runs, and an adopted conversation where it was saved.
    const resolved = input.forkFrom
      ? await resolveStructuredAgentSessionForkIntent({
          ...input,
          forkFrom: input.forkFrom,
          host: getStructuredAgentSessionHost(),
          location: await this.host.workspaces.locations.resolve(input.worktree)
        })
      : await this.resolveLaunchIntent(
          { ...input, structuredAgentCliSourceEvidence },
          this.host.accounts.homes.resolverFor(
            input.agent,
            input.worktree,
            'launch',
            hostLaunchDirectory
          )
        )
    return !resolved.hostLaunchDirectory && hostLaunchDirectory
      ? { ...resolved, hostLaunchDirectory }
      : resolved
  }

  private async resolveLaunchIntent(
    input: StructuredAgentSessionCreateIntentInput,
    resolveAccountHome: ReturnType<StructuredAgentAccountHomes['resolverFor']>
  ): Promise<AgentSessionAttachParams & { hostLaunchDirectory?: string }> {
    const support = await this.support(input.worktree, input.agent, {
      resumesConversation: input.resumeFrom !== undefined
    })
    // Adopting a conversation reads the agent's own transcript, so only an agent registered with an
    // importer adopts.
    const transcriptImport = structuredAgentRuntimeMetadata(input.agent)?.transcriptImport
    if (!resolveAccountHome || !support.supported || (input.resumeFrom && !transcriptImport)) {
      // An offline project says so, whichever runtime it is set to.
      if (!support.supported) {
        assertWslBridgePathOnline(
          (await this.host.workspaces.resolveFileTarget(input.worktree)).worktree.path
        )
      }
      throw agentSessionRefusalError('structured_agent_session_unsupported', {
        reason: 'hostUnsupported',
        ...(support.installation ? { agentInstallation: support.installation } : {})
      })
    }
    await this.host.accounts.prepareLaunch(input.agent)
    const settings = this.host.workspaces.requireStore().getSettings()
    const launchEnv = this.host.accounts.launchEnv(input.agent, settings)
    let { seedOptions: options, permissionOrigin } = await this.launchSeedForWorkspace(
      input.worktree,
      input.agent,
      input.seedSource ?? 'configured',
      { resumeFrom: input.resumeFrom !== undefined }
    )
    const location = await this.host.workspaces.locations.resolve(input.worktree)
    const definition = requireRegisteredStructuredAgent(input.agent)
    const host = getStructuredAgentSessionHost()
    const committedReplay = resolveCommittedStructuredAgentSessionAdoptionIntent({
      host,
      ...input,
      location,
      ...(options ? { options } : {})
    })
    if (committedReplay) {
      return committedReplay
    }
    const resumeFrom = input.resumeFrom
    if (resumeFrom) {
      await this.host.cliWriterGuard.assertResumeWritersExited(input.agent, resumeFrom)
    }
    const workspaceCwd = resumeFrom
      ? (await this.host.workspaces.resolveFileTarget(input.worktree)).worktree.path
      : ''
    const permissionMode = options?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
    const selectedAccountHome = await resolveAccountHome({ launchEnv, location }, permissionMode)
    // Adoption pins the transcript's actual account home; fresh-create defaults may open a blank conversation under the old name.
    const adoption =
      resumeFrom && transcriptImport
        ? await resolveStructuredAgentSessionAdoptionForCreate({
            settings,
            agent: input.agent,
            transcriptImport,
            providerSessionId: resumeFrom.providerSessionId,
            resolveTranscriptSource: () =>
              structuredAgentCliSourceFromEvidence({
                agent: input.agent,
                resumeFrom,
                workspaceId: location.workspaceId,
                evidence: input.structuredAgentCliSourceEvidence
              }),
            prepareCodexResume: this.host.getCodexResumePreparer() ?? undefined,
            selectedAccountHome,
            launchEnv: await resolveHostStructuredAgentLaunchEnvironment(input.agent, settings),
            workspaceCwd
          })
        : null
    // Re-resolve inherited permissions against the adopted subfolder when resume narrows launch cwd.
    if (adoption && adoption.folder && adoption.folder !== workspaceCwd) {
      const adoptedSeed = await this.launchSeedForWorkspace(
        input.worktree,
        input.agent,
        input.seedSource ?? 'configured',
        { resumeFrom: true, overrideCwd: adoption.folder }
      )
      options = adoptedSeed.seedOptions
      permissionOrigin = adoptedSeed.permissionOrigin
    }
    return {
      envelope: {
        sessionId: input.envelope.sessionId,
        clientOperationId: input.envelope.clientOperationId,
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      location,
      provider: input.agent,
      agent: input.agent,
      accountHome: adoption ? adoption.accountHome : selectedAccountHome,
      ...(options ? { options } : {}),
      ...(permissionOrigin ? { permissionModeOrigin: permissionOrigin } : {}),
      ...(input.resumeFrom && adoption
        ? {
            adopt: structuredAgentSessionAdoptAttach({
              definition,
              handleNamesTranscript: transcriptImport!.handleNamesTranscript,
              ...(input.agent === 'codex'
                ? {
                    conversationStore:
                      transcriptImport!.conversationStore({
                        accountHome: adoption.accountHome,
                        launchEnv
                      }) ?? undefined
                  }
                : {}),
              transcriptPath: adoption.transcriptPath,
              providerSessionId: input.resumeFrom.providerSessionId,
              workspaceCwd: adoption.folder,
              conversationName: adoption.conversationName
            })
          }
        : {}),
      ...(adoption && adoption.folder !== workspaceCwd
        ? { hostLaunchDirectory: adoption.folder }
        : {}),
      runtimeKind: 'native'
    }
  }
}
