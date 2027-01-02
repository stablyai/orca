import { readHookAgentProcess } from '../../agent-status/process/agent-process-presence'
import { readHostVisibleProcess } from '../../agent-status/process/linux-pid-namespace'
import { isInheritedHookStatus } from '../presence/agent-hook-presence-transition'
import { readHookProcessAdmission } from '../presence/agent-hook-owner-presence'
import type { AgentMainAgentStatus } from '../../agent-status/lifecycle/main-agent-status'
import type { AgentStatusHarness } from '../../agent-status/contracts/agent-status-types'
import type { AgentHookSource } from '../transport/agent-hook-relay'
import {
  admitLocalClaudeCompactCompletion,
  readClaudeCompactTrigger
} from '../providers/claude/lifecycle/claude-compact-completion'
import {
  buildProcessExitSessionEndEvent,
  isProcessExitSessionEnd,
  parseHookEnvelope
} from '../hook-envelope'
import { readFirstString } from '../interactive-tool'
import type { AgentHookEventPayload } from '../listener-event'
import { normalizeClaudePromptId, normalizeGrokPromptId } from '../listener-limits'
import type { HookListenerState } from '../listener-state'
import { extractPromptText } from '../prompt-fields'
import { normalizeProviderEvent } from '../provider-dispatch'
import { hasExplicitUserPrompt, isNewTurnEvent } from '../provider-event-routing'
import { hasExplicitAmpPrompt } from '../providers/amp/amp-events'
import {
  isOpenCodeSharedServerPost,
  resolveOpenCodeSharedServerEnvelope,
  suppressOpenCodeSharedServerPost,
  trackOpenCodePaneLaunchToken
} from '../opencode-session-registry'
import { claudeRowHasUnlistedLiveWork } from '../providers/claude/lifecycle/claude-pane-hold-evidence'
import { readUnboundCodexStop } from '../providers/codex/codex-ephemeral-threads'
import { readString } from '../tool-input-preview'
import { readClaudeBatchSettledRequests } from '../claude-settled-permission-requests'
import { hasClaudePluginPermissionOrigin } from '../claude-tool-request-identity'
import { hasSeparateHookSessionAdmission, readPaneSessionContext } from '../pane-provider-session'
import { withMuseLiveEffort } from '../providers/muse/muse-live-effort'
import { routeJcodeHelperHook } from '../providers/jcode/jcode-helper-permission-wait'
import { readTurnlessPost } from './turnless-post-placeholder'
import { orderClaudeHook } from '../providers/claude/lifecycle/claude-prompt-turn-order'
import { createClaudeClearSessionContext } from '../providers/claude/lifecycle/claude-clear-session'

/** A sandboxed agent's hook that arrives after its end; with no process recorded, only its session tells. */
function isLateSandboxedHook(
  hook: { source: AgentHookSource; eventName: unknown; session: string | undefined },
  row: AgentHookEventPayload | undefined
): boolean {
  const recorded = row?.agentPresence
  return (
    recorded?.ended === true &&
    !recorded.process &&
    hook.session !== undefined &&
    recorded.session === hook.session &&
    !isNewTurnEvent(hook.source, hook.eventName)
  )
}

/** Canonical transport-agnostic normalization entry shared by main and relay listeners. */

export function normalizeHookPayload(
  state: HookListenerState,
  source: AgentHookSource,
  body: unknown,
  expectedEnv: string,
  options: {
    deferCompactOwnershipToClient?: boolean
    /** A restarted relay has no row to restate, but its client may. */
    deferRowRestatementToClient?: boolean
    previousOpenCodeMainAgent?: AgentMainAgentStatus
    bindingStatusByPaneKey?: ReadonlyMap<string, AgentHookEventPayload>
    /** Spool replay restates recorded evidence; it never advances turn identity. */
    isReplay?: boolean
    /** Custom CLI agent ID when a hook arrived via `/hook/custom/<preset>/<agentId>`. */
    agentTypeOverride?: string
    /** Underlying harness dialect for a custom CLI agent using a built-in hook preset. */
    harness?: AgentStatusHarness
    admitOpenCodeTui?: (
      identity: Pick<
        AgentHookEventPayload,
        'paneKey' | 'launchToken' | 'hookEventName' | 'hasExplicitPrompt'
      >
    ) => boolean | 'preserve-poster'
  } = {}
): AgentHookEventPayload | null {
  const envelope = parseHookEnvelope(
    state,
    source,
    body,
    expectedEnv,
    options.isReplay,
    options.agentTypeOverride
  )
  if (!envelope) {
    return null
  }
  const { record, eventName, hookPayloadRecord } = envelope
  const stamped = {
    paneKey: envelope.paneKey,
    tabId: envelope.tabId,
    worktreeId: envelope.worktreeId,
    launchToken: envelope.launchToken
  }
  if (source === 'claude') {
    state.claudeUnconfirmedRestoredStatusPaneKeys.delete(stamped.paneKey)
  }
  const sessions = readPaneSessionContext(state, source, envelope, eventName)
  const { providerSession, statusAdmissionSession, antigravityTranscriptOrigin } = sessions
  // Before prompt and tool caches: a helper's turn must not reset the root turn's caches either.
  const helper = routeJcodeHelperHook(state, source, envelope, options.bindingStatusByPaneKey)
  if (helper !== undefined) {
    return helper
  }
  if (source === 'opencode' && record.opencodeTui === 1 && !providerSession) {
    return null
  }
  if (suppressOpenCodeSharedServerPost(state, source, record, providerSession?.id)) {
    return null
  }
  const extractedPrompt = extractPromptText(hookPayloadRecord)
  // A TUI's physical launch must pass the host fence before borrowing its creator's identity.
  const tuiAdmission =
    source === 'opencode' && record.opencodeTui === 1 && isOpenCodeSharedServerPost(source, record)
      ? options.admitOpenCodeTui?.({
          paneKey: stamped.paneKey,
          launchToken: stamped.launchToken,
          hookEventName: typeof eventName === 'string' ? eventName : undefined,
          hasExplicitPrompt: hasExplicitUserPrompt(
            source,
            eventName,
            extractedPrompt,
            extractedPrompt.text
          )
        })
      : undefined
  if (tuiAdmission === false) {
    return null
  }
  // Rewrite frozen OpenCode1 server stamps before status/routing/fences use the wrong pane (#21359).
  const { paneKey, tabId, worktreeId, launchToken } =
    tuiAdmission === 'preserve-poster'
      ? stamped
      : resolveOpenCodeSharedServerEnvelope({
          state,
          source,
          stamped,
          sessionId: providerSession?.id,
          body: record
        })
  // Track only resolved tokens or stale shared-server stamps can poison the live pane cache.
  if (tuiAdmission !== 'preserve-poster') {
    trackOpenCodePaneLaunchToken(state, paneKey, launchToken)
  }
  const providerPromptId =
    source === 'claude'
      ? normalizeClaudePromptId(hookPayloadRecord.prompt_id)
      : source === 'grok'
        ? normalizeGrokPromptId(hookPayloadRecord.promptId ?? hookPayloadRecord.prompt_id)
        : undefined
  const compactTrigger = readClaudeCompactTrigger(source, eventName, hookPayloadRecord)
  if (compactTrigger === null) {
    return null
  }
  const previousStatus = state.lastStatusByPaneKey.get(paneKey)
  const reportedProcess = readHookAgentProcess(source, record.agentProcess)
  const agentProcess = readHostVisibleProcess(reportedProcess)
  const admissionStatus =
    hasSeparateHookSessionAdmission(source) && options.bindingStatusByPaneKey
      ? options.bindingStatusByPaneKey.get(paneKey)
      : previousStatus
  // A relay's provider view lags its committed rows; process evidence reads the committed one.
  const committedRows = options.bindingStatusByPaneKey ?? state.lastStatusByPaneKey
  const processAdmission = readHookProcessAdmission(state, committedRows, {
    paneKey,
    worktreeId,
    process: agentProcess
  })
  const isSandboxed = reportedProcess !== undefined && agentProcess === undefined
  const claudeClear = createClaudeClearSessionContext({
    state,
    source,
    paneKey,
    eventName,
    hookPayload: hookPayloadRecord,
    continuesOwnerSession: sessions.continuesOwnerSession === true,
    previousStatus,
    sessionId: providerSession?.id,
    isReplay: options.isReplay === true
  })
  const teammateName =
    source === 'claude' && eventName === 'TeammateIdle'
      ? readString(hookPayloadRecord, 'teammate_name')
      : undefined
  const pluginOriginToolRequest =
    source === 'claude' &&
    hasClaudePluginPermissionOrigin(state, paneKey, eventName, hookPayloadRecord)
  const effectiveAgentType = options.agentTypeOverride ?? source
  if (
    processAdmission.refused ||
    (isSandboxed &&
      isLateSandboxedHook(
        { source, eventName, session: providerSession?.id },
        committedRows.get(paneKey)
      )) ||
    isInheritedHookStatus(
      {
        paneKey,
        worktreeId,
        connectionId: null,
        hookEventName: typeof eventName === 'string' ? eventName : undefined,
        toolUseId: readFirstString(hookPayloadRecord, ['tool_use_id', 'toolUseId']),
        ...(pluginOriginToolRequest ? { pluginOriginToolRequest: true as const } : {}),
        toolAgentId: readFirstString(hookPayloadRecord, ['agent_id', 'agentId']),
        teammateName,
        providerSession: providerSession ?? undefined,
        statusAdmissionSession,
        ...claudeClear.markers,
        agentPresence: reportedProcess
          ? { agent: effectiveAgentType, process: reportedProcess }
          : undefined,
        payload: { agentType: effectiveAgentType, state: 'working', prompt: '' }
      },
      admissionStatus,
      processAdmission.verdict
    )
  ) {
    return null
  }
  claudeClear.observeEnd()
  // Only manual PostCompact clears a turn; auto compaction must not consume its ownership slot.
  if (
    !admitLocalClaudeCompactCompletion(
      state,
      source,
      eventName,
      compactTrigger,
      paneKey,
      previousStatus,
      providerPromptId,
      providerSession ?? undefined,
      options.deferCompactOwnershipToClient === true
    )
  ) {
    return null
  }

  const agentPresence = agentProcess
    ? { agent: effectiveAgentType, process: agentProcess, sessionOwner: true as const }
    : undefined
  if (reportedProcess && isProcessExitSessionEnd(eventName, hookPayloadRecord)) {
    return buildProcessExitSessionEndEvent({
      eventName,
      hookPayload: hookPayloadRecord,
      paneKey,
      source,
      agentType: effectiveAgentType,
      launchToken,
      tabId,
      worktreeId,
      providerSession: providerSession ?? undefined,
      agentPresence: agentPresence ?? { agent: effectiveAgentType },
      previousPayload: previousStatus?.payload
    })
  }

  // Only admitted events may advance turn identity.
  const turnOrder = orderClaudeHook(state, source, paneKey, eventName, hookPayloadRecord, options)
  if (!turnOrder) {
    return null
  }
  const dispatched = normalizeProviderEvent({
    state,
    source,
    eventName: turnOrder.eventName,
    opensTurn: turnOrder.opensTurn,
    promptText: extractedPrompt.text,
    paneKey,
    hookPayload: turnOrder.hookPayload,
    envelope: record,
    extractedPrompt,
    previousOpenCodeMainAgent: options.previousOpenCodeMainAgent,
    antigravityTranscriptOrigin,
    bindingStatusByPaneKey: options.bindingStatusByPaneKey,
    incomingProcess: agentProcess
  })
  const turnlessPost = readTurnlessPost(source, eventName, hookPayloadRecord, {
    hasProviderSession: providerSession !== null,
    clientMayHoldRow: options.deferRowRestatementToClient === true && !previousStatus
  })
  const transportPayload = dispatched.payload ?? turnlessPost.placeholder
  const restoredUnconfirmed =
    source === 'claude' && state.claudeUnconfirmedRestoredStatusPaneKeys.delete(paneKey)
  if (!transportPayload) {
    return null
  }
  claudeClear.recordEmission()
  const grokActiveTurn = source === 'grok' ? state.grokActiveTurnByPaneKey.get(paneKey) : undefined
  const claudeBatchSettledRequests =
    source === 'claude' && eventName === 'PostToolBatch'
      ? readClaudeBatchSettledRequests(hookPayloadRecord)
      : undefined

  const resolvedProviderSession =
    providerSession && source === 'muse'
      ? withMuseLiveEffort(state, paneKey, providerSession)
      : providerSession
  return {
    paneKey,
    source,
    agentPresence,
    launchToken,
    tabId,
    worktreeId,
    // Normalization is transport-agnostic; only ingestRemote knows the mux identity to stamp.
    connectionId: null,
    ...(restoredUnconfirmed ? { restoredUnconfirmed: true } : {}),
    hasExplicitPrompt:
      source === 'amp'
        ? hasExplicitAmpPrompt(eventName, extractedPrompt.text, hookPayloadRecord)
          ? true
          : undefined
        : !dispatched.answeredQuestion &&
          hasExplicitUserPrompt(
            source,
            dispatched.eventName,
            extractedPrompt,
            dispatched.resolvedPromptText,
            dispatched.hasTranscriptPromptEvidence
          ),
    // A delayed submission can wake a snooze without reopening a turn or clearing a permission.
    promptInteractionKey:
      turnOrder.firstLatePromptId &&
      hasExplicitUserPrompt(source, eventName, extractedPrompt, dispatched.resolvedPromptText)
        ? turnOrder.firstLatePromptId
        : dispatched.promptInteractionKey,
    hookEventName: typeof dispatched.eventName === 'string' ? dispatched.eventName : undefined,
    unboundCodexStop: readUnboundCodexStop(source, eventName, hookPayloadRecord, previousStatus),
    providerPromptId:
      source === 'grok' ? (grokActiveTurn?.promptId ?? providerPromptId) : providerPromptId,
    grokPromptBoundary: grokActiveTurn ? true : undefined,
    compactTrigger,
    toolUseId: readFirstString(turnOrder.hookPayload, ['tool_use_id', 'toolUseId']),
    ...(turnOrder.pluginOriginToolRequest ? { pluginOriginToolRequest: true as const } : {}),
    toolAgentId: readFirstString(hookPayloadRecord, ['agent_id', 'agentId']),
    teammateName,
    toolAgentType: readString(hookPayloadRecord, 'agent_type'),
    ...(source === 'claude'
      ? {
          claudeRunningNonAgentTask: claudeRowHasUnlistedLiveWork(state, paneKey)
        }
      : {}),
    ...(claudeBatchSettledRequests ? { claudeSettledRequests: claudeBatchSettledRequests } : {}),
    ...(resolvedProviderSession ? { providerSession: resolvedProviderSession } : {}),
    ...(statusAdmissionSession ? { statusAdmissionSession } : {}),
    ...claudeClear.markers,
    ...turnlessPost.markers,
    ...dispatched.hostTurnSignals,
    ...turnOrder.hostTurnSignals,
    ...(dispatched.replyCandidate ? { replyCandidate: dispatched.replyCandidate } : {}),
    payload: options.agentTypeOverride
      ? {
          ...transportPayload,
          agentType: options.agentTypeOverride,
          ...(options.harness ? { harness: options.harness } : {})
        }
      : transportPayload
  }
}
