import { applyAgentCopyById } from '../../../../shared/agent-launch/catalog/agent-copies'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { resolveStructuredAgentSessionForkIntent } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-fork-intent'
import {
  captureStructuredAgentCliSource,
  structuredAgentCliSourceFromEvidence
} from '../../../native-chat/conversation-adoption/structured-agent-cli-source'
import type { OrcaRuntimeWithRestoreStructuredAgentSessionTabsOnce as RestoreStructuredAgentSessionTabsOnceMethods } from './structured-session-tab-restoration'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { OrcaRuntimeWithStructuredResumeFolderCheck } from './structured-session-resume-folder-check'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import {
  resolveCommittedStructuredAgentSessionAdoptionIntent,
  requireUnownedStructuredAgentSessionAdoption,
  resolveStructuredAgentSessionAdoptionForCreate,
  structuredAgentSessionAdoptAttach,
  type StructuredAgentSessionCreateIntentInput
} from '../../agent-session/ownership/structured-agent-session-create-adoption'
import type { AgentSessionAttachParams } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-attach'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import { structuredAgentCreateSupportAt } from '../../agent-session/launch/structured-agent-create-support-at'
import type { StructuredAgentCreateSupportOptions } from '../../agent-session/launch/structured-agent-create-support-at'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { structuredLaunchSeedOptions } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import { hasPersistedStructuredAgentSessionStore as hasPersistedStructuredAgentSessionStoreOnDisk } from '../../agent-session/records/agent-session-record-store-slot'
import { ensureStructuredAgentSessionHostUnlessRefused } from '../../agent-session/installation/structured-agent-session-host-refusal'
import { ensureStructuredAgentSessionHostAfterStartupOpen } from '../../agent-session/installation/structured-agent-session-runtime'
import { agentCopySettingsRuntime as copyRuntime } from '../../agent-session/installation/structured-agent-copy-launch-resolver'
import { getProfileUserDataPath } from '../../../orca-profiles/profile-storage-paths'
import { isFloatingWorkspaceSelector } from '../../../../shared/workspace/identity/floating-workspace-worktree'
import { folderIdOfSelector } from '../../../../shared/workspace/identity/workspace-scope'
import {
  isLocalBotHomeDirectory,
  lookupFolderWorkspace
} from '../../../workspaces/cleanup/chat-history/deleted-bot-home-paths'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'

export abstract class OrcaRuntimeWithGetStructuredAgentSessionCreateSupport extends OrcaRuntimeWithStructuredResumeFolderCheck {
  protected abstract restoreStructuredAgentSessionTabsOnce(
    ...args: Parameters<
      RestoreStructuredAgentSessionTabsOnceMethods['restoreStructuredAgentSessionTabsOnce']
    >
  ): ReturnType<
    RestoreStructuredAgentSessionTabsOnceMethods['restoreStructuredAgentSessionTabsOnce']
  >

  /** A workspace, or a repo a workspace is about to be created in, which runs where the repo does. */
  async getStructuredAgentSessionCreateSupport(
    place: string | { repo: string },
    agent: StructuredAgentId,
    options?: StructuredAgentCreateSupportOptions
  ): ReturnType<typeof structuredAgentCreateSupportAt> {
    const accountHome = () => this.resolveStructuredAgentAccountHome(agent, 'read')
    const at = { ...options, agent, runtime: copyRuntime(this, options?.agentCopy), accountHome }
    if (typeof place === 'string') {
      const target = () => this.resolveRuntimeFileTarget(place)
      const location = await this.resolveStructuredAgentSessionLocation(place)
      return structuredAgentCreateSupportAt({
        ...at,
        location,
        workspacePath: async () => (await target()).worktree.path
      })
    }
    const repo = await this.resolveRepoSelector(place.repo)
    const location = this.structuredAgentSessionLocationForRepo(repo)
    return structuredAgentCreateSupportAt({ ...at, location, workspacePath: async () => repo.path })
  }

  /** Use this runtime's registered definition to pin account home; reads/create must not install the host just to inspect it. */
  protected requireRegisteredStructuredAgent(agent: StructuredAgentId) {
    const definition = structuredAgentRuntimeMetadata(agent)?.definition
    if (!definition) {
      throw agentSessionRefusalError('structured_agent_session_unsupported', {
        reason: 'hostUnsupported'
      })
    }
    return definition
  }

  /** Share new-chat selection between create and createSupport so client pickers show what create will run. */
  structuredAgentSessionLaunchSeedOptions(
    agent: StructuredAgentId,
    source: 'chat' | 'configured' = 'configured'
  ): Record<string, string> | undefined {
    return structuredLaunchSeedOptions(this.requireStore().getSettings(), agent, source)
  }

  async resolveStructuredAgentSessionCreateIntent(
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
        await this.assertStructuredAdoptionTerminalWritersExited(input.agent, providerSessionId)
        throw ownerConflict
      }
    }
    const structuredAgentCliSourceEvidence =
      input.structuredAgentCliSourceEvidence ??
      (input.resumeFrom?.cliSource
        ? captureStructuredAgentCliSource(
            () => this.getAgentProviderSessionRows(),
            input.resumeFrom.cliSource,
            (source) => this.getStructuredAgentCliSourceRoute(source)
          )
        : undefined)
    const botFolderId = folderIdOfSelector(input.worktree)
    const botFolder = botFolderId
      ? lookupFolderWorkspace(this.requireStore(), botFolderId)
      : undefined
    const botHomeFolder = botFolder && !botFolder.connectionId ? botFolder.folderPath : undefined
    const hostLaunchDirectory = isFloatingWorkspaceSelector(input.worktree)
      ? (await this.resolveRuntimeFileTarget(input.worktree)).worktree.path
      : isLocalBotHomeDirectory(botHomeFolder)
        ? botHomeFolder
        : undefined
    // A fork runs where its source runs, and an adopted conversation where it was saved.
    const resolved = input.forkFrom
      ? await resolveStructuredAgentSessionForkIntent({
          ...input,
          forkFrom: input.forkFrom,
          host: getStructuredAgentSessionHost(),
          location: await this.resolveStructuredAgentSessionLocation(input.worktree),
          readAgentCopySettings: () => this.requireStore().getSettings()
        })
      : await this.resolveStructuredAgentSessionIntent(
          { ...input, structuredAgentCliSourceEvidence },
          this.structuredAgentAccountHomeResolver(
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

  protected async resolveStructuredAgentSessionIntent(
    input: StructuredAgentSessionCreateIntentInput,
    resolveAccountHome:
      | ((
          context: {
            launchEnv: NodeJS.ProcessEnv
            location: {
              executionHostId: string
              wslDistro: string | null
              workspaceId: string
              workspaceKind: 'folder' | 'git-worktree'
            }
          },
          permissionMode?: string
        ) => AgentSessionAccountHome | Promise<AgentSessionAccountHome>)
      | null
  ): Promise<AgentSessionAttachParams & { hostLaunchDirectory?: string }> {
    const support = await this.getStructuredAgentSessionCreateSupport(input.worktree, input.agent, {
      agentCopy: input.agentCopy,
      resumesConversation: input.resumeFrom !== undefined
    })
    // Adopting a conversation reads the agent's own transcript, so only an agent registered with an
    // importer adopts.
    const transcriptImport = structuredAgentRuntimeMetadata(input.agent)?.transcriptImport
    if (!resolveAccountHome || !support.supported || (input.resumeFrom && !transcriptImport)) {
      throw agentSessionRefusalError('structured_agent_session_unsupported', {
        reason: 'hostUnsupported',
        ...(support.installation ? { agentInstallation: support.installation } : {})
      })
    }
    await this.accounts.prepareHostAgentLaunch(input.agent)
    const settings = this.requireStore().getSettings()
    // A copy's chat seeds and resolves its account from the copy's own values.
    const ownSettings = applyAgentCopyById(settings, input.agentCopy)
    const launchEnv = this.structuredAgentLaunchEnv(input.agent, ownSettings)
    const seed = input.resumeFrom ? { ...ownSettings, agentLaunchChoices: undefined } : ownSettings
    const options = structuredLaunchSeedOptions(
      seed,
      input.agent,
      input.agentCopy ? 'configured' : (input.seedSource ?? 'configured')
    )
    const location = await this.resolveStructuredAgentSessionLocation(input.worktree)
    const definition = this.requireRegisteredStructuredAgent(input.agent)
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
      await this.assertStructuredAdoptionTerminalWritersExited(
        input.agent,
        resumeFrom.providerSessionId
      )
    }
    const workspaceCwd = resumeFrom
      ? (await this.resolveRuntimeFileTarget(input.worktree)).worktree.path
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
            prepareCodexResume: this.prepareAiVaultSessionResumeFn ?? undefined,
            selectedAccountHome,
            launchEnv: await resolveHostStructuredAgentLaunchEnvironment(input.agent, ownSettings),
            workspaceCwd: workspaceCwd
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
      provider: input.agent,
      agent: input.agent,
      accountHome: adoption ? adoption.accountHome : selectedAccountHome,
      ...(options ? { options } : {}),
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

  restoreStructuredAgentSessionTabs(): Promise<void> {
    this.structuredAgentSessionTabRestorePromise ??=
      this.restoreStructuredAgentSessionTabsOnce().then(
        () => {
          // Only host answers finalize restoration; without one, retry so journals opened later can publish.
          if (
            this.structuredAgentSessionInventoryUnverifiable ||
            !getStructuredAgentSessionHost()
          ) {
            this.structuredAgentSessionTabRestorePromise = null
          }
        },
        (error) => {
          this.structuredAgentSessionTabRestorePromise = null
          throw error
        }
      )
    return this.structuredAgentSessionTabRestorePromise
  }

  prepareStructuredAgentSessionStartupRestoration(): Promise<void> {
    this.structuredAgentSessionStartupRestorePromise ??= this.continueAfterStartupRestoration(
      this.prepareStructuredAgentSessionStartupRestorationOnce()
    ).catch((error) => {
      this.structuredAgentSessionStartupRestorePromise = null
      throw error
    })
    return this.structuredAgentSessionStartupRestorePromise
  }

  protected async prepareStructuredAgentSessionStartupRestorationOnce(): Promise<void> {
    const startup = this.structuredAgentSessionStartupOpen
    this.structuredAgentSessionStartupOpen = undefined
    if (!startup && !this.hasPersistedStructuredAgentSessionStore()) {
      return
    }
    // Load durable agent records before reconciling daemon inventory; refused hosts block only structured requests, not app startup.
    // This startup's refused open is its answer; a later chat request retries the install.
    const restored = await ensureStructuredAgentSessionHostUnlessRefused(() =>
      ensureStructuredAgentSessionHostAfterStartupOpen(startup?.opened, (request) =>
        this.ensureStructuredAgentSessionHost(request)
      )
    )
    if (restored !== false) {
      await this.refreshMobileSessionPtyRecords()
      await getStructuredAgentSessionHost()?.reconcileRestartLeases()
    }
  }

  protected hasPersistedStructuredAgentSessionStore(): boolean {
    return hasPersistedStructuredAgentSessionStoreOnDisk(getProfileUserDataPath())
  }
}
