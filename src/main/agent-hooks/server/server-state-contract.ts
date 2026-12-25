import type { ClaudeRunningNonAgentTask } from '../../../shared/agent-hook-listener/providers/claude/background-tasks/claude-background-task-inventory'
import type {
  AgentProcessPresence,
  AgentProcessVerdict
} from '../../../shared/agent-status/process/agent-process-presence'

import type { HookListenerState } from '../../../shared/agent-hook-listener/listener-state'

import type { AgentStatusObservationOrigin } from '../../../shared/agent-status/contracts/agent-status-observation'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type { AgentHookSource } from '../../../shared/agent-hook-listener/transport/agent-hook-relay'
import type { SpoolRecord } from '../../../shared/agent-hook-listener/transport/agent-hook-spool'

import type {
  AgentHookProviderSessionIdentity,
  AgentHookStatusChangeEntry,
  EnrichedAgentHookEventPayload,
  NormalizedLocalHook
} from './server-types'

import type { ProgramStatusFacetStore } from './program-status/facet-store'
import type { TmuxPaneStatus } from './tmux-pane-status'

export abstract class AgentHookServerStateContract {
  protected abstract readonly programStatusFacets: ProgramStatusFacetStore
  protected abstract state: HookListenerState
  protected abstract readonly tmuxStatus: TmuxPaneStatus

  protected abstract withdrawReplayObservation(paneKey: string): void

  protected abstract ingestSpoolRecord(record: SpoolRecord, answerBy?: number): Promise<void> | void

  protected abstract buildStatusChangeNotification(): {
    statuses: AgentHookStatusChangeEntry[]
    providerSessions: AgentHookProviderSessionIdentity[]
  }

  protected abstract notifyStatusChangeListeners(): void

  protected abstract applyNormalizedStatus(
    payload: AgentHookEventPayload,
    onAccepted?: () => void,
    origin?: AgentStatusObservationOrigin,
    observedAt?: number,
    mutationBefore?: EnrichedAgentHookEventPayload
  ): EnrichedAgentHookEventPayload | undefined

  protected abstract emitEnrichedStatus(enriched: EnrichedAgentHookEventPayload): void

  protected abstract clearAssistantMessageRetry(paneKey: string): void

  protected abstract clearTranscriptPoll(paneKey: string): void

  protected abstract clearAllTranscriptPolls(): void

  protected abstract normalizeLocalHookPayload(
    source: AgentHookSource,
    body: unknown
  ): NormalizedLocalHook

  protected abstract setClaudeBackgroundEvidence(
    paneKey: string,
    runningTasks: readonly ClaudeRunningNonAgentTask[] | undefined,
    hasActiveCron: boolean
  ): void

  protected abstract toRetainedProviderSessionRow(
    entry: EnrichedAgentHookEventPayload | null | undefined
  ): EnrichedAgentHookEventPayload | null

  protected abstract hasLiveClaimsForPaneKey(paneKey: string): boolean

  abstract checkAgentPresence(paneKey: string): Promise<AgentProcessVerdict | null>

  abstract checkAgentPresenceAfterHook(
    event: AgentHookEventPayload,
    row: AgentHookEventPayload
  ): void

  abstract reconcileEndedProcessForPaneKeys(
    paneKeys: Iterable<string>,
    options?: { preserveResumeIdentity?: boolean; endedPresence?: AgentProcessPresence }
  ): number

  protected abstract clearPaneState(
    paneKey: string,
    options?: {
      emitStatusRowMutation?: boolean
      preserveTmuxInnerSubjects?: boolean
      statusUnavailable?: true
      forgetAgentExit?: true
    }
  ): void

  protected abstract deleteStatusEntry(
    paneKey: string,
    options?: { preserveAuthority?: boolean }
  ): EnrichedAgentHookEventPayload | null

  protected abstract hydrateLastStatusFromDisk(): void

  abstract _getStateForTests(): HookListenerState

  abstract _resetPromptSentDedupeForTests(): void

  abstract _resetConnectionTimestampWatermarksForTests(): void
}
