import { stat } from 'node:fs/promises'
import type { StructuredSessionLocations } from './structured-session-locations'
import type { StructuredChatHost } from './structured-chat-host-contract'
import { AGENT_CHAT_PERMISSION_MODE_OPTION_ID } from '#shared/agent-launch/permissions/agent-chat-permission-mode'
import { structuredLaunchSeedOptions } from '#shared/native-chat/input/session-options/native-chat-session-option-defaults'
import type { StructuredAgentId } from '#shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import { structuredAgentRuntimeMetadata } from '../../agent-session/installation/structured-agent-runtime-metadata'
import { resolveHostStructuredAgentLaunchEnvironment } from '../../agent-session/launch/structured-agent-launch-support'
import { findStructuredAgentSessionAdoptionTranscript } from '../../agent-session/ownership/structured-agent-session-adoption-transcript'
import {
  resolveAdoptedTranscriptFolder,
  adoptionChecksFolder
} from '../../../native-chat/agent-session-journal/history-import/adopted-transcript-source'
import {
  LEGACY_IMPORT_BLOCK_LIMITS,
  MAX_LEGACY_IMPORT_RETAINED_BYTES
} from '../../../native-chat/agent-session-journal/history-import/journal-transcript-import-limits'
import {
  agentSessionRefusalError,
  isAgentSessionRefusalError
} from '#shared/agent-session/failures/agent-session-wire-refusals'
import { namesCliConversation } from '#shared/agent-session/view/structured-agent-cli-conversation-adoption'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { isWslUncPath } from '#shared/file-access/wsl-paths'
import { needsWslHostResolution } from '../../../native-chat/transcript-discovery/host-readable-transcript-path'
import { parseSshTranscriptPath } from '../../../native-chat/transcript-filesystem/ssh-transcript-path'
import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import type { StructuredAgentAccountHomes } from './structured-session-account-home'
import type { RuntimeStore } from '../../construction/runtime-store-contract'

export type StructuredSessionResumeCheckHost = {
  requireStore(): RuntimeStore
  prepareHostAgentLaunch(agent: StructuredAgentId): Promise<unknown>
  resolveWorkspacePath(selector: string): Promise<string>
  getLaunchEnv: StructuredChatHost['structuredAgentLaunchEnv']
  resolveLocation: StructuredSessionLocations['resolve']
  getAccountHomeResolver: StructuredAgentAccountHomes['resolverFor']
  getAgentProviderSessionRows(): AgentStatusIpcPayload[]
}

/** Whether a chat can take over a terminal's conversation, asked before a client closes that terminal. */
export class StructuredSessionResumeCheck {
  constructor(private readonly host: StructuredSessionResumeCheckHost) {}

  /** Prepare Antigravity history before closing its terminal; create reuses it if unchanged. */
  async assertAntigravityTranscript(
    worktreeSelector: string,
    providerSessionId: string,
    signal?: AbortSignal
  ): Promise<void> {
    throwIfSignalAborted(signal)
    const source = await this.findTranscript(worktreeSelector, 'antigravity', providerSessionId)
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

  /** Create's other-folder refusal for a resume, asked before a client closes the terminal running
   *  the conversation. Finds the transcript as create does; anything else is left to create. */
  async assertFolder(
    worktreeSelector: string,
    agent: StructuredAgentId,
    providerSessionId: string
  ): Promise<void> {
    if (!adoptionChecksFolder(agent)) {
      return
    }
    const found = await this.findTranscript(worktreeSelector, agent, providerSessionId).catch(
      () => null
    )
    if (found) {
      await resolveAdoptedTranscriptFolder({
        agent,
        filePath: found.transcriptPath,
        source: { providerSessionId, workspaceCwd: found.workspaceCwd }
      })
    }
  }

  /** Refuses a saved conversation create cannot find: with its terminal closed, clients replace it
   *  with a blank chat. One never saved still passes. */
  async assertSavedConversationFound(
    worktreeSelector: string,
    agent: StructuredAgentId,
    providerSessionId: string
  ): Promise<void> {
    const savedPath = await this.savedTranscriptPath(agent, providerSessionId)
    if (!savedPath) {
      return
    }
    // The reported file usually settles it without searching the store.
    const reported = await this.findTranscript(
      worktreeSelector,
      agent,
      providerSessionId,
      savedPath
    ).catch(() => null)
    if (reported) {
      return
    }
    await this.findTranscript(worktreeSelector, agent, providerSessionId).catch(
      (error: unknown) => {
        if (
          isAgentSessionRefusalError(error) &&
          error.refusal.details?.reason === 'transcriptNotFound'
        ) {
          throw agentSessionRefusalError('agent_session_identity_required', {
            reason: 'transcriptUnreadable'
          })
        }
      }
    )
  }

  /** The transcript the terminal's agent reported, when it is a file on this host. */
  private async savedTranscriptPath(
    agent: StructuredAgentId,
    providerSessionId: string
  ): Promise<string | null> {
    const path = this.host
      .getAgentProviderSessionRows()
      .find((row) => !row.structuredHost && namesCliConversation(row, agent, providerSessionId))
      ?.providerSession?.transcriptPath?.trim()
    if (
      !path ||
      isWslUncPath(path) ||
      needsWslHostResolution(path) ||
      parseSshTranscriptPath(path)
    ) {
      return null
    }
    return stat(path).then(
      (stats) => (stats.isFile() ? path : null),
      () => null
    )
  }

  private async findTranscript(
    worktreeSelector: string,
    agent: StructuredAgentId,
    providerSessionId: string,
    /** Checks this file alone, without preparing the account for a launch. */
    reportedPath?: string
  ): Promise<{ transcriptPath: string; workspaceCwd: string } | null> {
    const transcriptImport = structuredAgentRuntimeMetadata(agent)?.transcriptImport
    const resolveAccountHome = this.host.getAccountHomeResolver(
      agent,
      worktreeSelector,
      reportedPath ? 'read' : 'launch'
    )
    if (!transcriptImport || !resolveAccountHome) {
      return null
    }
    if (!reportedPath) {
      await this.host.prepareHostAgentLaunch(agent)
    }
    const settings = this.host.requireStore().getSettings()
    const launchEnv = this.host.getLaunchEnv(agent, settings)
    const location = await this.host.resolveLocation(worktreeSelector)
    const workspaceCwd = await this.host.resolveWorkspacePath(worktreeSelector)
    const permissionMode = structuredLaunchSeedOptions(
      { ...settings, agentLaunchChoices: undefined },
      agent
    )?.[AGENT_CHAT_PERMISSION_MODE_OPTION_ID]
    const { adoption } = await findStructuredAgentSessionAdoptionTranscript({
      settings,
      agent,
      transcriptImport,
      providerSessionId,
      ...(reportedPath
        ? {
            resolveTranscriptSource: () => ({
              kind: 'matched' as const,
              transcriptPath: reportedPath
            })
          }
        : {}),
      selectedAccountHome: await resolveAccountHome({ launchEnv, location }, permissionMode),
      launchEnv: await resolveHostStructuredAgentLaunchEnvironment(agent, settings),
      workspaceCwd
    })
    return { transcriptPath: adoption.transcriptPath, workspaceCwd }
  }
}
