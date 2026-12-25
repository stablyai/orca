import type { AgentStatusIpcPayload } from '../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentProviderSessionMetadata } from '../../../shared/agent-session/lifecycle/agent-session-resume'
import { sameAgentStatusTerminalOwner } from '../../../shared/agent-status/identity/agent-status-terminal-owner'
import { structuralValuesEqualIgnoringUndefined } from '../../../shared/collections/structural-value-equality'
import type { AgentHookEventPayload } from '../../../shared/agent-hook-listener/listener-event'
import type {
  AgentHookStatusRowIdentity,
  AgentHookStatusRowMutation,
  EnrichedAgentHookEventPayload,
  StatusRowMutationListener
} from './server-types'
import { publishedOrcaSessionId } from '../identity/pane-agent-identities'
import { cliWriterTopology } from './cli-writer-topology'
import { AgentHookServerListeners } from './server-listeners'

function toMutationIdentity(
  row: EnrichedAgentHookEventPayload | null | undefined
): AgentHookStatusRowIdentity | null {
  if (!row) {
    return null
  }
  return {
    paneKey: row.paneKey,
    ...(row.providerSession ? { providerSession: row.providerSession } : {}),
    ...(row.payload.agentType ? { agentType: row.payload.agentType } : {}),
    ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
    ...(row.terminalHandle ? { terminalHandle: row.terminalHandle } : {})
  }
}

// Field-wise comparison matching toAgentStatusIpcPayload minus transient clocks/tokens
// (receivedAt, evidenceObservedAt, observation, launchToken, promptInteractionKey) without allocating.
function semanticRowsEqual(
  before: EnrichedAgentHookEventPayload | null | undefined,
  after: EnrichedAgentHookEventPayload | null | undefined
): boolean {
  if (before === after || (!before && !after)) {
    return true
  }
  if (!before || !after) {
    return false
  }
  return (
    Object.is(before.payload.state, after.payload.state) &&
    Object.is(before.paneKey, after.paneKey) &&
    Object.is(before.tabId, after.tabId) &&
    Object.is(before.worktreeId, after.worktreeId) &&
    Object.is(before.connectionId, after.connectionId) &&
    Object.is(before.stateStartedAt, after.stateStartedAt) &&
    Object.is(before.visibleStateStartedAt, after.visibleStateStartedAt) &&
    Object.is(before.turnStartedAt, after.turnStartedAt) &&
    Object.is(before.turnEndedAt, after.turnEndedAt) &&
    Object.is(before.turnEndDisposition, after.turnEndDisposition) &&
    (cliWriterTopology(before) === 'shared') === (cliWriterTopology(after) === 'shared') &&
    Boolean(before.providerSessionOnly) === Boolean(after.providerSessionOnly) &&
    Boolean(before.restoredUnconfirmed) === Boolean(after.restoredUnconfirmed) &&
    (before.structuredHost || undefined) === (after.structuredHost || undefined) &&
    (before.terminalHandle || undefined) === (after.terminalHandle || undefined) &&
    Object.is(
      publishedOrcaSessionId(before.agentIdentity),
      publishedOrcaSessionId(after.agentIdentity)
    ) &&
    structuralValuesEqualIgnoringUndefined(before.paneSleep, after.paneSleep) &&
    structuralValuesEqualIgnoringUndefined(before.providerSession, after.providerSession) &&
    structuralValuesEqualIgnoringUndefined(before.programStatus, after.programStatus) &&
    structuralValuesEqualIgnoringUndefined(before.payload, after.payload)
  )
}

export abstract class AgentHookServerRowOwnership extends AgentHookServerListeners {
  /** Set only for the direct applyNormalizedStatus call of applyRestatedStatus. */
  protected restatingStatus = false
  /** Set only while restating a person's Yes on a Claude permission dialog, which the hold would refuse. */
  private settlingClaudePermission = false

  protected whileSettlingClaudePermission<T>(settles: boolean, restate: () => T): T {
    this.settlingClaudePermission = settles
    try {
      return restate()
    } finally {
      // A refused restatement never reaches the update that consumes the flag; never let it reach a real hook.
      this.settlingClaudePermission = false
    }
  }

  /** Read and clear the one-shot restatement flags so nested updates never inherit them. */
  protected takeRestatement(): { restated: boolean; settlesClaudePermission: boolean } {
    const taken = {
      restated: this.restatingStatus,
      settlesClaudePermission: this.settlingClaudePermission
    }
    this.restatingStatus = false
    this.settlingClaudePermission = false
    return taken
  }

  /** Orca's own restatement of a row (an inferred settle, a timer or poll republish) carries the
   *  row's evidence; only the agent's own events may name or replace the pane's owner. */
  protected applyRestatedStatus(
    incoming: AgentHookEventPayload
  ): EnrichedAgentHookEventPayload | undefined {
    if (
      incoming.payload.state === 'done' &&
      this.terminalPaneLifecycle?.isStopping(incoming.paneKey) &&
      this.state.lastStatusByPaneKey.get(incoming.paneKey)?.payload.state !== 'done'
    ) {
      return undefined
    }
    this.restatingStatus = true
    try {
      return this.applyNormalizedStatus(incoming)
    } finally {
      this.restatingStatus = false
    }
  }

  _resetRowOwnershipForTests(): void {
    this.paneKeyByTerminalHandle.clear()
    this.providerSessionStatusRows.invalidate()
  }

  getPublicStatusSnapshotForPane(paneKey: string, terminalHandle?: string | null) {
    const rows = this.getStatusRowsForPaneOrHandle(paneKey, terminalHandle)
    return rows.length === 0 ? rows : rows.filter((row) => row.providerSessionOnly !== true)
  }

  getProviderSessionSourceRowsForTab(tabId: string): AgentStatusIpcPayload[] {
    return this.providerSessionStatusRows.forTab(tabId)
  }

  getProviderSessionSourceRowsForSessionId(sessionId: string): AgentStatusIpcPayload[] {
    return this.providerSessionStatusRows.forSessionId(sessionId)
  }

  getProviderSessionSourceRowsForSession(
    agent: string,
    session: AgentProviderSessionMetadata
  ): AgentStatusIpcPayload[] {
    return this.providerSessionStatusRows.forSession(agent, session)
  }

  subscribeStatusRowMutations(listener: StatusRowMutationListener): () => void {
    this.statusRowMutationListeners.add(listener)
    return () => {
      this.statusRowMutationListeners.delete(listener)
    }
  }

  protected getStatusPaneKeyForTerminalHandle(terminalHandle: string): string | undefined {
    return this.paneKeyByTerminalHandle.get(terminalHandle)
  }

  protected sameTerminalOwner(
    previous: Pick<AgentHookEventPayload, 'connectionId' | 'worktreeId'>,
    incoming: Pick<AgentHookEventPayload, 'connectionId' | 'worktreeId'>
  ): boolean {
    return sameAgentStatusTerminalOwner(previous, incoming)
  }

  protected retainedOwnerLaunchTokenHash(
    paneKey: string,
    incoming: Pick<AgentHookEventPayload, 'connectionId' | 'worktreeId'>
  ): string | undefined {
    const fence = this.restartedStatusLaunchTokenHashByPaneKey.get(paneKey)
    const authority = this.persistedAuthorityCommitmentsByPaneKey.get(paneKey)
    return fence?.allowRetainedOwner &&
      authority?.worktreeId &&
      incoming.worktreeId &&
      this.sameTerminalOwner(authority, incoming)
      ? authority.launchTokenHash
      : undefined
  }

  protected commitStatusRowMutation(
    before: EnrichedAgentHookEventPayload | null | undefined,
    after: EnrichedAgentHookEventPayload | null | undefined,
    emit = true
  ): boolean {
    if (
      before?.terminalHandle &&
      this.paneKeyByTerminalHandle.get(before.terminalHandle) === before.paneKey
    ) {
      this.paneKeyByTerminalHandle.delete(before.terminalHandle)
    }
    if (after?.terminalHandle) {
      this.paneKeyByTerminalHandle.set(after.terminalHandle, after.paneKey)
    }
    for (const key of new Set([before?.paneKey, after?.paneKey])) {
      if (key) {
        this.providerSessionStatusRows.updatePane(key)
      }
    }
    if (!emit || semanticRowsEqual(before, after)) {
      return false
    }
    this.notifyStatusRowMutationListeners({
      before: toMutationIdentity(before),
      after: toMutationIdentity(after)
    })
    return true
  }

  /** A Codex question, or a wait over one, keeps its row identical across hooks, so their arrival renews its freshness.
   *  Orca's own restatements, polls and replays are no evidence that the agent still runs. */
  protected commitAppliedStatusRow(
    before: EnrichedAgentHookEventPayload | null | undefined,
    row: EnrichedAgentHookEventPayload,
    fromAgentHook: boolean
  ): void {
    if (
      this.commitStatusRowMutation(before, row) ||
      !fromAgentHook ||
      !row.hookEventName ||
      row.isReplay === true ||
      row.restoredUnconfirmed === true ||
      row.providerSessionOnly === true ||
      row.payload.agentType !== 'codex' ||
      row.payload.state !== 'waiting'
    ) {
      return
    }
    this.emitStatusFreshnessObservation({
      paneKey: row.paneKey,
      state: row.payload.state,
      receivedAt: row.receivedAt,
      observedInCurrentRuntime: true,
      ...(row.worktreeId ? { worktreeId: row.worktreeId } : {}),
      ...(row.terminalHandle ? { terminalHandle: row.terminalHandle } : {})
    })
  }

  /** Facet-only ticks reach row/window readers, without triggering enriched transition subscribers. */
  protected republishProgramStatusFacet(paneKey: string): void {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Main admits enriched legacy rows; the shared view declares their base event type.
    const row = this.state.lastStatusByPaneKey.get(paneKey) as
      | EnrichedAgentHookEventPayload
      | undefined
    if (!row || row.providerSessionOnly === true) {
      return
    }
    this.onAgentStatus?.({ ...this.programStatusFacets.stitch(row), programStatusOnly: true })
    const identity = toMutationIdentity(row)
    this.notifyStatusRowMutationListeners({ before: identity, after: identity })
  }

  protected publishAgentIdentityProjection(row: EnrichedAgentHookEventPayload): void {
    // An id is no provider event: drop the row's last hook signals so no reader re-acts on them.
    const {
      hookEventName: _hookEventName,
      hasExplicitPrompt: _hasExplicitPrompt,
      promptInteractionKey: _promptInteractionKey,
      authorityRestartId: _authorityRestartId,
      ...projection
    } = row
    this.onAgentStatus?.({
      ...this.programStatusFacets.stitch(projection),
      isReplay: true,
      identityOnly: true
    })
    const identity = toMutationIdentity(row)
    this.notifyStatusRowMutationListeners({ before: identity, after: identity })
  }

  private notifyStatusRowMutationListeners(mutation: AgentHookStatusRowMutation): void {
    for (const listener of this.statusRowMutationListeners) {
      try {
        listener(mutation)
      } catch (error) {
        console.error('[agent-hooks] status-row mutation listener threw', error)
      }
    }
  }
}
