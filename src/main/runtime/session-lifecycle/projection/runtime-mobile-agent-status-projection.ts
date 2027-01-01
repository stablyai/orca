import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import {
  workingHookOwnsIdleTitleInterval,
  codexHookReportsRunningTurn,
  completedTurnFields,
  ptyStatusEvidenceAt
} from './runtime-mobile-agent-status-evidence'
import {
  AGENT_STATUS_STALE_AFTER_MS,
  agentStatusAuthorityObservedAt
} from '#shared/agent-status/contracts/agent-status-freshness'
import { isClaudeLeadAwaitingWatchedShell } from '#shared/agent-status/lifecycle/agent-lead-status-fold'
import type { AgentStatusEntry } from '#shared/agent-status/contracts/agent-status-types'
import type { AgentProviderSessionMetadata } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  classifyAgentTitle,
  terminalTitleBlocksExplicitAgentStatus
} from '../../workspaces/process-listing/runtime-worktree-status-projection'
import {
  toHookLiveAgentRow,
  type HookLiveAgentRow
} from '../../workspaces/process-listing/hook-live-agent-row'
import type {
  RuntimeLeafRecord,
  RuntimePtyWorktreeRecord
} from '../../terminal/records/runtime-terminal-state-records'
import { codexAsyncQuestionOutlivesWorkingTitle } from './codex-async-question-title-hold'
import { publishedSessionFields } from './published-session-fields'

// Moves ordering past title evidence without extending the row's freshness.
function advancePastPtyStatusEvidence(
  status: AgentStatusEntry,
  pty: RuntimePtyWorktreeRecord,
  titleEvidenceAt: number
): AgentStatusEntry {
  const updatedAt = Math.max(status.updatedAt, ptyStatusEvidenceAt(pty, titleEvidenceAt))
  return updatedAt === status.updatedAt
    ? status
    : { ...status, updatedAt, evidenceObservedAt: agentStatusAuthorityObservedAt(status) }
}

export function renewRuntimeMobileAgentStatusFromPtyTitle(
  status: AgentStatusEntry | null,
  pty: RuntimePtyWorktreeRecord | null,
  options: { preserveQuestionUnderShellTitle?: boolean } = {}
): AgentStatusEntry | null {
  if (!status || !pty) {
    return status
  }
  // Same-class Claude title repaints can postdate a fresh permission hook without
  // contradicting it; only a working or released-pane title retires the question (#11761).
  if (
    ((status.state === 'waiting' || status.state === 'blocked') &&
      pty.lastAgentStatus === 'idle' &&
      Date.now() - agentStatusAuthorityObservedAt(status) <= AGENT_STATUS_STALE_AFTER_MS) ||
    codexAsyncQuestionOutlivesWorkingTitle(status, pty)
  ) {
    return status
  }
  if (
    options.preserveQuestionUnderShellTitle &&
    status.interactivePrompt != null &&
    terminalTitleBlocksExplicitAgentStatus(pty.lastOscTitle)
  ) {
    return status
  }
  const titleConfirmsWait =
    pty.lastAgentStatus === 'permission' &&
    (status.state === 'waiting' || status.state === 'blocked')
  const richStatusCanOwnTitleInterval =
    codexHookReportsRunningTurn(status, agentStatusAuthorityObservedAt(status), pty) ||
    pty.lastAgentStatusRichInvalidatedAtEpochMs === null ||
    agentStatusAuthorityObservedAt(status) > pty.lastAgentStatusRichInvalidatedAtEpochMs ||
    (titleConfirmsWait &&
      agentStatusAuthorityObservedAt(status) > (pty.permissionWaitHookedAfterEpochMs ?? Infinity))
  const titleEvidenceAt = pty.lastOscTitleEpochMs
  // Idle/shutdown titles describe presence, not a second end of an already completed turn.
  if (
    status.state === 'done' &&
    status.restoredUnconfirmed !== true &&
    pty.lastAgentStatus !== 'working' &&
    pty.lastAgentStatus !== 'permission'
  ) {
    // A shell title means the agent quit, so its model can no longer be switched (#26191).
    const current =
      status.modelSwitchCommand && terminalTitleBlocksExplicitAgentStatus(pty.lastOscTitle)
        ? { ...status, modelSwitchCommand: undefined }
        : status
    return advancePastPtyStatusEvidence(current, pty, titleEvidenceAt ?? 0)
  }
  if (titleEvidenceAt === null) {
    return richStatusCanOwnTitleInterval ? status : null
  }
  const buildTitleOnlyStatus = (
    state: AgentStatusEntry['state'],
    updatedAt: number,
    stateStartedAt: number
  ): AgentStatusEntry => ({
    state,
    prompt: '',
    updatedAt,
    stateStartedAt,
    paneKey: status.paneKey,
    stateHistory: [],
    ...(status.personSentAt !== undefined ? { personSentAt: status.personSentAt } : {}),
    ...(status.agentType ? { agentType: status.agentType } : {}),
    // The model outlives the turn, not the agent: a shell title means it quit (#26191).
    ...(terminalTitleBlocksExplicitAgentStatus(pty.lastOscTitle)
      ? {}
      : {
          ...(status.model ? { model: status.model } : {}),
          ...(status.modelSwitchCommand ? { modelSwitchCommand: status.modelSwitchCommand } : {})
        }),
    ...(status.terminalHandle ? { terminalHandle: status.terminalHandle } : {}),
    ...(status.orchestration ? { orchestration: status.orchestration } : {}),
    ...(status.worktreeId ? { worktreeId: status.worktreeId } : {}),
    ...(status.tabId ? { tabId: status.tabId } : {}),
    ...(status.terminalTitle ? { terminalTitle: status.terminalTitle } : {}),
    ...publishedSessionFields(status),
    ...(state === 'done' ? completedTurnFields(status) : {})
  })
  const titleConfirmsState =
    (pty.lastAgentStatus === 'working' && status.state === 'working') || titleConfirmsWait
  if (!titleConfirmsState) {
    // A repaint of the idle interval preceding this hook is not a new turn boundary.
    if (workingHookOwnsIdleTitleInterval(status, agentStatusAuthorityObservedAt(status), pty)) {
      // The row must outrank a title-only frame from before this idle interval, so it moves to the
      // interval's start; a repaint moves it no further. A running Codex row keeps its own time, or
      // an interrupted turn would displace a client's newer Done.
      return codexHookReportsRunningTurn(status, agentStatusAuthorityObservedAt(status), pty)
        ? status
        : advancePastPtyStatusEvidence(status, pty, 0)
    }
    if (
      richStatusCanOwnTitleInterval &&
      agentStatusAuthorityObservedAt(status) >= titleEvidenceAt
    ) {
      return status
    }
    if (pty.lastAgentStatus === null && !terminalTitleBlocksExplicitAgentStatus(pty.lastOscTitle)) {
      // Advance updatedAt past prior title-only working so clients accept the hook; preserve evidenceObservedAt for freshness (#28102).
      return status.state !== 'working' && titleEvidenceAt > status.updatedAt
        ? {
            ...status,
            updatedAt: titleEvidenceAt,
            evidenceObservedAt: agentStatusAuthorityObservedAt(status)
          }
        : status
    }
    const titleState =
      pty.lastAgentStatus === 'working'
        ? 'working'
        : pty.lastAgentStatus === 'permission'
          ? 'blocked'
          : 'done'
    return buildTitleOnlyStatus(
      titleState,
      ptyStatusEvidenceAt(pty, titleEvidenceAt),
      pty.lastAgentStatusStartedAtEpochMs ?? titleEvidenceAt
    )
  }
  const richStatusOwnsCurrentState =
    Date.now() - agentStatusAuthorityObservedAt(status) <= AGENT_STATUS_STALE_AFTER_MS &&
    richStatusCanOwnTitleInterval
  // Fresh explicit evidence from this title interval owns acknowledgement identity.
  const stateStartedAt = richStatusOwnsCurrentState
    ? status.stateStartedAt
    : (pty.lastAgentStatusStartedAtEpochMs ?? status.stateStartedAt)
  if (richStatusOwnsCurrentState) {
    pty.lastAgentStatusStartedAtEpochMs = stateStartedAt
  }
  const updatedAt = Math.max(status.updatedAt, titleEvidenceAt)
  if (!richStatusOwnsCurrentState) {
    return buildTitleOnlyStatus(status.state, ptyStatusEvidenceAt(pty, updatedAt), stateStartedAt)
  }
  return updatedAt === status.updatedAt && stateStartedAt === status.stateStartedAt
    ? status
    : { ...status, updatedAt, stateStartedAt }
}

export type RuntimeHookAgentRowLookup = {
  providerSession: AgentProviderSessionMetadata | null
  executionHost: 'shared' | undefined
  /** The host's Orca id for that provider session's conversation (see `AgentStatusEntry`). */
  orcaSessionId: string | null | undefined
  providerSessionAgentType: string | null
  providerSessionReceivedAt: number | null
  agentType: string | null
  agentIsLive: boolean
  live: HookLiveAgentRow | null
  /** Latest nonterminal row hydrated across a host restart: unverifiable, never live. */
  restored: HookLiveAgentRow | null
  /** The newest row's model, stale or not: it belongs to the session, not the turn (#26191). */
  model: Pick<AgentStatusIpcPayload, 'agentType' | 'model' | 'modelSwitchCommand'> | null
}

/** Resume identity stays valid until relaunch; ownership and live status remain freshness-bounded. */
export function selectRuntimeHookAgentRowForPane(
  rows: readonly AgentStatusIpcPayload[]
): RuntimeHookAgentRowLookup {
  let session: AgentStatusIpcPayload | null = null
  let agent: AgentStatusIpcPayload | null = null
  let live: AgentStatusIpcPayload | null = null
  let restored: AgentStatusIpcPayload | null = null
  let newest: AgentStatusIpcPayload | null = null
  let confirmedReceivedAt = -Infinity
  const now = Date.now()
  const freshAfter = now - AGENT_STATUS_STALE_AFTER_MS
  for (const entry of rows) {
    if (entry.providerSession && (!session || entry.receivedAt > session.receivedAt)) {
      session = entry
    }
    if (
      entry.agentType &&
      (entry.providerSessionOnly !== true ||
        // A resumed idle Pi has only its resume-only row (#10814); after its exit that row stays for resume alone.
        (entry.agentType === 'pi' && entry.providerSession != null && entry.agentEnded !== true)) &&
      (entry.paneSleep || (entry.evidenceObservedAt ?? entry.receivedAt) >= freshAfter) &&
      (!agent || entry.receivedAt > agent.receivedAt)
    ) {
      agent = entry
    }
    if (!newest || entry.receivedAt > newest.receivedAt) {
      newest = entry
    }
    if (entry.providerSessionOnly !== true && entry.restoredUnconfirmed !== true) {
      confirmedReceivedAt = Math.max(confirmedReceivedAt, entry.receivedAt)
    }
    if (
      entry.providerSessionOnly !== true &&
      // Restored rows cannot prove liveness because the turn may have ended while offline (#12346).
      entry.restoredUnconfirmed !== true &&
      (entry.paneSleep ||
        isClaudeLeadAwaitingWatchedShell(entry) ||
        (entry.evidenceObservedAt ?? entry.receivedAt) >= freshAfter) &&
      (!live || entry.receivedAt > live.receivedAt)
    ) {
      live = entry
    }
    if (
      entry.providerSessionOnly !== true &&
      entry.restoredUnconfirmed === true &&
      entry.state !== 'done' &&
      // Unverifiable lasts as long as hydration keeps the row; going quiet is not exit evidence.
      (!restored || entry.receivedAt > restored.receivedAt)
    ) {
      restored = entry
    }
  }
  // A confirmed row at least as new as the restored one supersedes it, stale or not.
  if (restored && confirmedReceivedAt >= restored.receivedAt) {
    restored = null
  }
  return {
    providerSession: session?.providerSession ?? null,
    executionHost: session?.executionHost,
    orcaSessionId: session?.orcaSessionId,
    providerSessionAgentType: session?.agentType ?? null,
    providerSessionReceivedAt: session?.receivedAt ?? null,
    agentType: agent?.agentType ?? null,
    agentIsLive: agent != null && agent.state !== 'done',
    live: live ? toHookLiveAgentRow(live) : null,
    restored: restored ? toHookLiveAgentRow(restored) : null,
    // A newest resume-only row means the agent ended, and its model went with it.
    model:
      newest?.model && newest.providerSessionOnly !== true
        ? {
            agentType: newest.agentType,
            model: newest.model,
            ...(newest.modelSwitchCommand ? { modelSwitchCommand: newest.modelSwitchCommand } : {})
          }
        : null
  }
}

export function resolveRuntimeHookLiveAgentRow(
  live: HookLiveAgentRow | null,
  pty: RuntimePtyWorktreeRecord | null,
  nonAgentTitle: boolean
): HookLiveAgentRow | null {
  if (!live) {
    return null
  }
  if (live.paneSleep) {
    return live
  }
  if (live.payload.interactivePrompt != null) {
    return live
  }
  if (
    !terminalTitleBlocksExplicitAgentStatus(pty?.lastOscTitle ?? null) &&
    live.payload.state === 'done' &&
    pty?.lastAgentStatus !== 'working' &&
    pty?.lastAgentStatus !== 'permission'
  ) {
    return live
  }
  if (workingHookOwnsIdleTitleInterval(live.payload, agentStatusAuthorityObservedAt(live), pty)) {
    return live
  }
  // Compare hook evidence against the pane's PTY wall-clock title, never replay delivery order.
  return !nonAgentTitle &&
    agentStatusAuthorityObservedAt({
      updatedAt: live.updatedAt,
      evidenceObservedAt: live.evidenceObservedAt
    }) >= (pty?.lastOscTitleEpochMs ?? 0)
    ? live
    : null
}

export function resolveMainLayoutStatusPty(
  leaf: RuntimeLeafRecord | null,
  liveLeafPty: RuntimePtyWorktreeRecord | null,
  mobileStatusPty: RuntimePtyWorktreeRecord | null
): RuntimePtyWorktreeRecord | null {
  const latestOscTitleAt = Math.max(leaf?.lastOscTitleAt ?? -1, liveLeafPty?.lastOscTitleAt ?? -1)
  const leafClearedOscTitle =
    leaf?.paneTitleAuthoritativeRevision !== undefined &&
    Boolean(leaf.paneTitle?.trim()) &&
    leaf.paneTitleUpdatedAt !== null &&
    leaf.paneTitleUpdatedAt >= latestOscTitleAt &&
    classifyAgentTitle(leaf.paneTitle ?? null) !== 'agent'
  return leafClearedOscTitle ? mobileStatusPty : (liveLeafPty ?? mobileStatusPty)
}

export {
  demoteRuntimeMobileAgentStatus,
  ptyStatusEvidenceAt
} from './runtime-mobile-agent-status-evidence'
