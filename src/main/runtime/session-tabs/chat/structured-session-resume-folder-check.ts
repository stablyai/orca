import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '../../../../shared/agent-launch/permissions/agent-chat-permission-mode'
import { structuredLaunchSeedOptions } from '../../../../shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { StructuredAgentId } from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import type { AgentSessionAccountHome } from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import type { StructuredAgentSessionAdoption } from '../../../native-chat/conversation-adoption/structured-agent-session-history-adoption'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import {
  assertAdoptionInLaunchAccount,
  findStructuredAgentSessionAdoptionTranscript
} from '../../agent-session/ownership/structured-agent-session-adoption-transcript'
import {
  resolveAdoptedTranscriptFolder,
  adoptionChecksFolder
} from '../../../native-chat/agent-session-journal/history-import/adopted-transcript-source'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from '../../../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import { StructuredSessionWorkspaceScope } from './structured-session-workspace-scope'

export abstract class OrcaRuntimeWithStructuredResumeFolderCheck extends StructuredSessionWorkspaceScope {
  /** Prepare Antigravity history before closing its terminal; create reuses it if unchanged. */
  async assertAntigravityAdoptionTranscript(
    worktreeSelector: string,
    providerSessionId: string,
    signal?: AbortSignal
  ): Promise<void> {
    throwIfSignalAborted(signal)
    const source = await this.findStructuredResumeTranscript(
      worktreeSelector,
      'antigravity',
      providerSessionId
    )
    throwIfSignalAborted(signal)
    const prepared = source
      ? await (
          await import('../../../native-chat/agent-session-journal/history-import/journal-antigravity-import')
        ).prepareAntigravityImport(
          providerSessionId,
          { filePath: source.transcriptPath, signal, cachePrepared: true },
          LEGACY_IMPORT_BLOCK_LIMITS,
          MAX_LEGACY_IMPORT_RETAINED_BYTES
        )
      : null
    throwIfSignalAborted(signal)
    if (!prepared?.ok || prepared.items.length === 0) {
      throw agentSessionRefusalError('agent_session_identity_required', {
        reason:
          !prepared || (prepared.ok && prepared.sourceEmpty)
            ? 'transcriptNotFound'
            : 'transcriptUnreadable'
      })
    }
  }
  /** Create's other-account and other-folder refusals for a resume, asked before a client closes the
   *  terminal running it. Finds the transcript as create does; anything else is left to create. */
  async assertStructuredAdoptionFolder(
    worktreeSelector: string,
    agent: StructuredAgentId,
    providerSessionId: string
  ): Promise<void> {
    if (!adoptionChecksFolder(agent)) {
      return
    }
    const found = await this.findStructuredResumeTranscript(
      worktreeSelector,
      agent,
      providerSessionId
    ).catch(() => null)
    if (found) {
      assertAdoptionInLaunchAccount(agent, found.accountHome, found.selectedAccountHome)
      await resolveAdoptedTranscriptFolder({
        agent,
        filePath: found.transcriptPath,
        source: { providerSessionId, workspaceCwd: found.workspaceCwd }
      })
    }
  }

  private async findStructuredResumeTranscript(
    worktreeSelector: string,
    agent: StructuredAgentId,
    providerSessionId: string
  ): Promise<
    | (StructuredAgentSessionAdoption & {
        workspaceCwd: string
        selectedAccountHome: AgentSessionAccountHome
      })
    | null
  > {
    const transcriptImport = structuredAgentRuntimeMetadata(agent)?.transcriptImport
    const resolveAccountHome = this.structuredAgentAccountHomeResolver(
      agent,
      worktreeSelector,
      'launch'
    )
    if (!transcriptImport || !resolveAccountHome) {
      return null
    }
    await this.accounts.prepareHostAgentLaunch(agent)
    const settings = this.requireStore().getSettings()
    const launchEnv = this.structuredAgentLaunchEnv(agent, settings)
    const location = await this.resolveStructuredAgentSessionLocation(worktreeSelector)
    const workspaceCwd = (await this.resolveRuntimeFileTarget(worktreeSelector)).worktree.path
    const permissionMode = structuredLaunchSeedOptions(
      { ...settings, agentLaunchChoices: undefined },
      agent
    )?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
    const selectedAccountHome = await resolveAccountHome({ launchEnv, location }, permissionMode)
    const { adoption } = await findStructuredAgentSessionAdoptionTranscript({
      settings,
      agent,
      transcriptImport,
      providerSessionId,
      selectedAccountHome,
      launchEnv: await resolveHostStructuredAgentLaunchEnvironment(agent, settings),
      workspaceCwd
    })
    return { ...adoption, workspaceCwd, selectedAccountHome }
  }
}
