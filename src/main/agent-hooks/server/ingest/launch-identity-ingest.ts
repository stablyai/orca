import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import { MAX_PANE_KEY_LEN } from '#shared/agent-hook-listener/listener-limits'
import { agentProviderSessionsEqual } from '#shared/agent-session/lifecycle/resume/agent-provider-session-equality'
import { pickParsedAgentStatusPayload } from '#shared/agent-status/contracts/agent-status-types'
import { sameAgentStatusTerminalOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import type { AgentExits } from '../exits/agent-exits'
import type { PaneAgents } from '../panes/pane-agents'
import type { PaneKeyAliases } from '../panes/pane-key-aliases'
import type { StatusPersistence } from '../persistence/status-persistence'
import type { HookRowWorkspaceFiling } from '../rows/hook-row-workspace-filing'
import type { HookStatusRows } from '../rows/hook-status-rows'
import type { StatusPublisher } from '../rows/status-publisher'
import type { StatusRowCommits } from '../rows/status-row-commits'
import type { StatusRowTiming } from '../rows/status-row-timing'
import { type EnrichedAgentHookEventPayload, isServerRow } from '../rows/status-row-types'
import type { AgentStatusApplier } from './agent-status-applier'
import type { LaunchResumeIdentityEvent } from './launch-resume-identity-event'

/** Seeds a pane with the conversation its launch resumes, before the agent's first hook. */
export class LaunchIdentityIngest {
  constructor(
    private readonly parts: {
      rows: Pick<HookStatusRows, 'get' | 'write'>
      aliases: Pick<PaneKeyAliases, 'resolve'>
      rowFiling: Pick<HookRowWorkspaceFiling, 'workspaceFor'>
      agents: Pick<PaneAgents, 'identityOf'>
      exits: Pick<AgentExits, 'forgetBefore'>
      rowTiming: Pick<StatusRowTiming, 'stamp'>
      commits: Pick<StatusRowCommits, 'commit'>
      persistence: Pick<StatusPersistence, 'schedule'>
      publisher: Pick<StatusPublisher, 'republishAsReplay'>
      applier: Pick<AgentStatusApplier, 'apply'>
    }
  ) {}

  /** Seed resume identity before the first hook; Codex SessionStart waits for the first turn (#10923). */
  record(event: LaunchResumeIdentityEvent): void {
    const paneKey = this.parts.aliases.resolve(event.paneKey.trim())
    const parsedPaneKey = parsePaneKey(paneKey)
    if (!parsedPaneKey || paneKey.length > MAX_PANE_KEY_LEN) {
      return
    }
    const worktreeId = this.parts.rowFiling.workspaceFor(
      paneKey,
      event.worktreeId?.trim() || undefined,
      null
    )
    if (worktreeId === null) {
      return
    }
    const previous = this.parts.rows.get(paneKey)
    if (!canMoveFrom(previous, event.movedFrom)) {
      return
    }
    // Check saved turn authority before the new process forgets its predecessor's exit.
    const savedIdentity = !previous ? this.parts.agents.identityOf(paneKey) : null
    this.parts.exits.forgetBefore(paneKey, event.launchedAt)
    const sameConversation =
      previous?.payload.agentType === event.agentType &&
      agentProviderSessionsEqual(event.agentType, previous?.providerSession, event.providerSession)
    if (
      previous &&
      !previous.agentPresence?.ended &&
      (sameConversation ||
        (previous.providerSessionOnly !== true &&
          'receivedAt' in previous &&
          typeof previous.receivedAt === 'number' &&
          previous.receivedAt >= event.launchedAt))
    ) {
      if (sameConversation && isServerRow(previous)) {
        const relaunched = previous.restoredUnconfirmed && previous.receivedAt < event.launchedAt
        // A late hook from the replaced process can be newer than the launch.
        const moved =
          (event.movedFrom || (event.launchedAt > 0 && event.agentType === 'codex')) &&
          event.providerSession.transcriptPath !== undefined &&
          event.providerSession.transcriptPath !== previous.providerSession?.transcriptPath
        if (moved || relaunched) {
          const row = {
            ...previous,
            ...(relaunched && { relaunched: true as const }),
            ...(moved && { providerSession: event.providerSession })
          }
          if (this.parts.rows.write(row) && moved) {
            this.parts.commits.commit(previous, row)
            this.parts.persistence.schedule()
            this.parts.publisher.republishAsReplay(row)
          }
        }
      }
      return
    }
    if (
      savedIdentity &&
      !savedIdentity.ended &&
      savedIdentity.status.agentType === event.agentType &&
      sameAgentStatusTerminalOwner(savedIdentity.status, {
        ...event,
        worktreeId,
        connectionId: null
      }) &&
      agentProviderSessionsEqual(
        event.agentType,
        savedIdentity.status.providerSession,
        event.providerSession
      )
    ) {
      const status = savedIdentity.status
      const recovered: EnrichedAgentHookEventPayload = {
        paneKey,
        tabId: parsedPaneKey.tabId,
        worktreeId: status.worktreeId,
        connectionId: status.connectionId,
        providerSession: event.providerSession,
        receivedAt: status.receivedAt,
        stateStartedAt: status.stateStartedAt,
        evidenceObservedAt: Date.now(),
        payload: pickParsedAgentStatusPayload(status)
      }
      recovered.observation = this.parts.rowTiming.stamp(recovered, 'launch', Date.now())
      if (this.parts.rows.write(recovered)) {
        this.parts.commits.commit(undefined, recovered)
        this.parts.persistence.schedule()
        this.parts.publisher.republishAsReplay(recovered)
      }
      return
    }
    const identity: AgentHookEventPayload &
      Pick<EnrichedAgentHookEventPayload, 'retainedForLiveness'> = {
      paneKey,
      tabId: parsedPaneKey.tabId,
      ...(worktreeId ? { worktreeId } : {}),
      connectionId: null,
      providerSession: event.providerSession,
      providerSessionOnly: true,
      // Hydration must retain this identity even if no first turn occurs before restart.
      retainedForLiveness: true,
      payload: { state: 'done', prompt: '', agentType: event.agentType }
    }
    this.parts.applier.apply(identity, { origin: 'launch' })
  }
}

function canMoveFrom(row: EnrichedAgentHookEventPayload | undefined, from?: string): boolean {
  return !from || (row?.providerSession?.transcriptPath === from && !row.agentPresence?.ended)
}
