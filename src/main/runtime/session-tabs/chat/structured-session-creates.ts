import { applyAgentCopyById } from '#shared/agent-launch/catalog/agent-copies'
import { agentCopySettingsRuntime as copyRuntime } from '../../agent-session/installation/structured-agent-copy-launch-resolver'
import { assertWslBridgePathOnline } from '../../../wsl/host-lifecycle/wsl-bridge-offline'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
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
    resolveFileTarget(selector: string): Promise<{ worktree: { path: string } }>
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
    const at = {
      ...options,
      agent,
      runtime: copyRuntime(this.host.workspaces, options?.agentCopy),
      accountHome
    }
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
    source: 'chat' | 'configured' = 'configured',
    agentCopy?: string
  ): Record<string, string> | undefined {
    return structuredLaunchSeedOptions(
      applyAgentCopyById(this.host.workspaces.requireStore().getSettings(), agentCopy),
      agent,
      agentCopy ? 'configured' : source
    )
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
          location: await this.host.workspaces.locations.resolve(input.worktree),
          readAgentCopySettings: () => this.host.workspaces.requireStore().getSettings()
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
    const { agent, agentCopy, resumeFrom, seedSource } = input
    const support = await this.support(input.worktree, agent, {
      agentCopy,
      resumesConversation: resumeFrom !== undefined
    })
    // Adopting a conversation reads the agent's own transcript, so only an agent registered with an
    // importer adopts.
    const transcriptImport = structuredAgentRuntimeMetadata(agent)?.transcriptImport
    if (!resolveAccountHome || !support.supported || (resumeFrom && !transcriptImport)) {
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
    await this.host.accounts.prepareLaunch(agent)
    const settings = this.host.workspaces.requireStore().getSettings()
    // A copy's chat seeds and resolves its account from the copy's own values.
    const ownSettings = applyAgentCopyById(settings, agentCopy)
    const launchEnv = this.host.accounts.launchEnv(agent, ownSettings)
    const seed = resumeFrom ? { ...ownSettings, agentLaunchChoices: undefined } : ownSettings
    const source = agentCopy ? 'configured' : (seedSource ?? 'configured')
    const options = structuredLaunchSeedOptions(seed, agent, source)
    const location = await this.host.workspaces.locations.resolve(input.worktree)
    const definition = requireRegisteredStructuredAgent(agent)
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
    if (resumeFrom) {
      await this.host.cliWriterGuard.assertResumeWritersExited(input.agent, resumeFrom)
    }
    const workspaceCwd = resumeFrom
      ? (await this.host.workspaces.resolveFileTarget(input.worktree)).worktree.path
      : ''
    const permissionMode = options?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
    const selectedAccountHome = await resolveAccountHome(
      { launchEnv, location, agentCopy },
      permissionMode
    )
    // Adoption pins the transcript's actual account home; fresh-create defaults may open a blank conversation under the old name.
    const adoption =
      resumeFrom && transcriptImport
        ? await resolveStructuredAgentSessionAdoptionForCreate({
            settings,
            agent,
            transcriptImport,
            providerSessionId: resumeFrom.providerSessionId,
            resolveTranscriptSource: () =>
              structuredAgentCliSourceFromEvidence({
                agent,
                resumeFrom,
                workspaceId: location.workspaceId,
                evidence: input.structuredAgentCliSourceEvidence
              }),
            prepareCodexResume: this.host.getCodexResumePreparer() ?? undefined,
            selectedAccountHome,
            launchEnv: await resolveHostStructuredAgentLaunchEnvironment(agent, ownSettings),
            workspaceCwd
          })
        : null
    return {
      envelope: {
        sessionId: input.envelope.sessionId,
        clientOperationId: input.envelope.clientOperationId,
        expectedRuntimeFence: null,
        payloadFingerprint: ''
      },
      location,
      provider: agent,
      agent,
      accountHome: adoption ? adoption.accountHome : selectedAccountHome,
      ...(options ? { options } : {}),
      ...(resumeFrom && adoption
        ? {
            adopt: structuredAgentSessionAdoptAttach({
              definition,
              handleNamesTranscript: transcriptImport!.handleNamesTranscript,
              ...(agent === 'codex'
                ? {
                    conversationStore:
                      transcriptImport!.conversationStore({
                        accountHome: adoption.accountHome,
                        launchEnv
                      }) ?? undefined
                  }
                : {}),
              transcriptPath: adoption.transcriptPath,
              providerSessionId: resumeFrom.providerSessionId,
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
