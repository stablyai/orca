import {
  type ClaudeSettledRequest,
  readClaudeSettledRequests
} from '#shared/agent-hook-listener/claude-settled-permission-requests'
import type { AgentHookEventPayload } from '#shared/agent-hook-listener/listener-event'
import {
  normalizeClaudePromptId,
  normalizeGrokPromptId
} from '#shared/agent-hook-listener/listener-limits'
import {
  isPiRowRestatement,
  restatePiRow
} from '#shared/agent-hook-listener/providers/pi-family/pi-row-restatement'
import { isTurnEndedAt } from '#shared/agent-hook-listener/state/agent-hook-turn-end-timing'
import {
  type AgentHookSource,
  isAgentHookSource
} from '#shared/agent-hook-listener/transport/agent-hook-relay'
import { AGENT_HOOK_SPOOL_MAX_AGE_MS } from '#shared/agent-hook-listener/transport/agent-hook-spool'
import { isWslHookRelayConnectionId } from '#shared/agent-hook-listener/transport/wsl-hook-relay-contract'
import { getAgentResumeArgv } from '#shared/agent-launch/startup/agent-resume-argv'
import {
  type AgentProviderSessionMetadata,
  normalizeAgentProviderSession
} from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  type AgentType,
  type HostTurnEndFacts,
  isTurnEndDisposition,
  normalizeAgentStatusPayload,
  type ParsedAgentStatusPayload
} from '#shared/agent-status/contracts/agent-status-types'
import { sameAgentStatusSessionOwner } from '#shared/agent-status/identity/agent-status-terminal-owner'
import {
  type AgentProcessPresence,
  readAgentProcessPresence
} from '#shared/agent-status/process/agent-process-presence'
import { firstHookHeardObserver } from '../../../telemetry/agent-hook-telemetry'

export type RemoteAgentStatusEnvelope = {
  paneKey: string
  tabId?: string
  worktreeId?: string
  env?: string
  version?: string
  launchToken?: string
  hostTurnRevision?: unknown
  hasExplicitPrompt?: boolean
  promptInteractionKey?: string
  agentPresence?: unknown
  endedByUser?: unknown
  hookEventName?: string
  source?: unknown
  providerPromptId?: unknown
  grokPromptBoundary?: unknown
  opensTurn?: unknown
  continuesOwnerSession?: unknown
  continuesFromSession?: unknown
  compactTrigger?: unknown
  toolUseId?: string
  pluginOriginToolRequest?: unknown
  claudeSettledRequests?: unknown
  toolAgentId?: string
  teammateName?: string
  toolAgentType?: string
  providerSession?: unknown
  providerSessionOnly?: unknown
  restatesClientRow?: unknown
  isReplay?: boolean
  turnEndedAt?: unknown
  turnEndDisposition?: unknown
  /** Fields shed to fit the relay frame; validate before restoration. */
  shedFields?: unknown
  claudeRunningNonAgentTask?: unknown
  /** Producing peer capabilities; absent on older peers, which use legacy defaults. */
  advertisedAgentStatusCapabilities?: readonly string[]
  statusUnavailable?: unknown
  evidenceAgeMs?: unknown
  spooledAgeMs?: unknown
  payload: unknown
}

export type RemoteEnvelopeFields = {
  hookEventName?: string
  source?: AgentHookSource
  providerPromptId?: string
  grokPromptBoundary?: true
  opensTurn?: true
  continuesOwnerSession?: true
  continuesFromSession?: string
  /** The execution host's turn-end facts, validated. */
  hostTurnEnd: HostTurnEndFacts
  compactTrigger?: 'manual' | 'auto'
  worktreeId?: string
  promptInteractionKey?: string
  toolUseId?: string
  pluginOriginToolRequest?: true
  claudeSettledRequests?: readonly ClaudeSettledRequest[]
  toolAgentId?: string
  teammateName?: string
  toolAgentType?: string
  providerSession?: NonNullable<ReturnType<typeof normalizeAgentProviderSession>>
  agentPresence?: AgentProcessPresence
  endedByUser?: true
  spooledAgeMs?: number
}

export function resolveRemoteEvidenceObservedAt(
  envelope: Pick<RemoteAgentStatusEnvelope, 'evidenceAgeMs' | 'spooledAgeMs' | 'isReplay'>
): number | undefined | null {
  const { evidenceAgeMs: age, spooledAgeMs, isReplay } = envelope
  if (
    (age !== undefined && (typeof age !== 'number' || !Number.isSafeInteger(age) || age < 0)) ||
    (spooledAgeMs !== undefined &&
      (isReplay !== true ||
        typeof spooledAgeMs !== 'number' ||
        !Number.isSafeInteger(spooledAgeMs) ||
        spooledAgeMs < 0 ||
        spooledAgeMs > AGENT_HOOK_SPOOL_MAX_AGE_MS))
  ) {
    return null
  }
  return age !== undefined ? Math.max(0, Date.now() - age) : undefined
}

/** The turn an envelope states; a relay without the row sends only the change, so this host's own row supplies it. */
export function resolveStatedPayload(
  envelope: RemoteAgentStatusEnvelope,
  { source, hookEventName, worktreeId, providerSession }: RemoteEnvelopeFields,
  shownRow: AgentHookEventPayload | undefined,
  connectionId: string | null
): ParsedAgentStatusPayload | null {
  const payload = normalizeAgentStatusPayload(envelope.payload)
  if (!payload || envelope.restatesClientRow !== true) {
    return payload
  }
  // Pi's curl fallback posts straight to this host while its WSL relay is down, unstamping the row it still owns.
  const unstampedByFallback =
    shownRow?.connectionId === null &&
    isWslHookRelayConnectionId(connectionId) &&
    providerSession !== undefined &&
    shownRow.providerSession?.id === providerSession.id
  return shownRow &&
    isPiRowRestatement(source, hookEventName) &&
    sameAgentStatusSessionOwner(unstampedByFallback ? { ...shownRow, connectionId } : shownRow, {
      connectionId,
      worktreeId,
      providerSession
    })
    ? restatePiRow(shownRow, hookEventName, payload)
    : null
}

export function normalizeRemoteEnvelopeFields(envelope: {
  hookEventName?: string
  source?: unknown
  providerPromptId?: unknown
  grokPromptBoundary?: unknown
  opensTurn?: unknown
  continuesOwnerSession?: unknown
  continuesFromSession?: unknown
  turnEndedAt?: unknown
  turnEndDisposition?: unknown
  compactTrigger?: unknown
  worktreeId?: string
  promptInteractionKey?: string
  toolUseId?: string
  pluginOriginToolRequest?: unknown
  claudeSettledRequests?: unknown
  isReplay?: boolean
  toolAgentId?: string
  teammateName?: string
  toolAgentType?: string
  providerSession?: unknown
  agentPresence?: unknown
  endedByUser?: unknown
  spooledAgeMs?: unknown
}): RemoteEnvelopeFields {
  const source = isAgentHookSource(envelope.source) ? envelope.source : undefined
  const hookEventName =
    typeof envelope.hookEventName === 'string' && envelope.hookEventName.trim().length > 0
      ? envelope.hookEventName.trim()
      : undefined
  const rawContinuesOwnerSession =
    source === 'claude' &&
    hookEventName === 'SessionStart' &&
    envelope.continuesOwnerSession === true &&
    envelope.isReplay !== true
  const rawContinuesFromSession =
    rawContinuesOwnerSession && typeof envelope.continuesFromSession === 'string'
      ? envelope.continuesFromSession.trim()
      : undefined
  // Fail closed when a peer sends continuesFromSession with an invalid value instead of falling back.
  const hasInvalidContinuesFromSession =
    rawContinuesOwnerSession &&
    envelope.continuesFromSession !== undefined &&
    (!rawContinuesFromSession || rawContinuesFromSession.length > 256)
  const continuesOwnerSession =
    rawContinuesOwnerSession && !hasInvalidContinuesFromSession ? (true as const) : undefined
  const continuesFromSession = continuesOwnerSession ? rawContinuesFromSession : undefined
  return {
    hookEventName,
    source,
    providerPromptId:
      source === 'claude'
        ? normalizeClaudePromptId(envelope.providerPromptId)
        : source === 'grok'
          ? normalizeGrokPromptId(envelope.providerPromptId)
          : undefined,
    grokPromptBoundary:
      source === 'grok' && envelope.grokPromptBoundary === true ? true : undefined,
    opensTurn:
      source === 'claude' && envelope.opensTurn === true && envelope.isReplay !== true
        ? true
        : undefined,
    continuesOwnerSession,
    continuesFromSession,
    hostTurnEnd: {
      ...(isTurnEndedAt(envelope.turnEndedAt) ? { turnEndedAt: envelope.turnEndedAt } : {}),
      ...(isTurnEndDisposition(envelope.turnEndDisposition)
        ? { turnEndDisposition: envelope.turnEndDisposition }
        : {})
    },
    compactTrigger:
      source === 'claude' &&
      (envelope.compactTrigger === 'manual' || envelope.compactTrigger === 'auto')
        ? envelope.compactTrigger
        : undefined,
    worktreeId:
      envelope.worktreeId !== undefined && envelope.worktreeId.trim().length > 0
        ? envelope.worktreeId.trim()
        : undefined,
    promptInteractionKey:
      typeof envelope.promptInteractionKey === 'string' &&
      envelope.promptInteractionKey.trim().length > 0
        ? envelope.promptInteractionKey.trim()
        : undefined,
    toolUseId:
      typeof envelope.toolUseId === 'string' && envelope.toolUseId.trim().length > 0
        ? envelope.toolUseId.trim()
        : undefined,
    pluginOriginToolRequest:
      source === 'claude' && envelope.pluginOriginToolRequest === true ? true : undefined,
    // Live hooks settle their own requests, except a batch end, which lists the requests it resolved; retained settlements repair replay gaps.
    claudeSettledRequests:
      source !== 'claude'
        ? undefined
        : envelope.isReplay === true
          ? readClaudeSettledRequests(envelope.claudeSettledRequests)
          : envelope.hookEventName === 'PostToolBatch'
            ? readClaudeSettledRequests(envelope.claudeSettledRequests, Number.POSITIVE_INFINITY)
            : undefined,
    toolAgentId:
      typeof envelope.toolAgentId === 'string' && envelope.toolAgentId.trim().length > 0
        ? envelope.toolAgentId.trim()
        : undefined,
    teammateName:
      typeof envelope.teammateName === 'string' && envelope.teammateName.trim().length > 0
        ? envelope.teammateName.trim()
        : undefined,
    toolAgentType:
      typeof envelope.toolAgentType === 'string' && envelope.toolAgentType.trim().length > 0
        ? envelope.toolAgentType.trim()
        : undefined,
    providerSession: normalizeAgentProviderSession(envelope.providerSession) ?? undefined,
    agentPresence: readAgentProcessPresence(envelope.agentPresence),
    // A relayed quit hook retires the pane's resume as a local one does; older relays omit it.
    endedByUser: envelope.endedByUser === true && envelope.isReplay !== true ? true : undefined,
    ...(envelope.isReplay === true &&
    typeof envelope.spooledAgeMs === 'number' &&
    Number.isSafeInteger(envelope.spooledAgeMs) &&
    envelope.spooledAgeMs >= 0 &&
    envelope.spooledAgeMs <= AGENT_HOOK_SPOOL_MAX_AGE_MS
      ? { spooledAgeMs: envelope.spooledAgeMs }
      : {})
  }
}

export function observeLiveWslHook(
  applied: AgentHookEventPayload | undefined,
  previousStatus: AgentHookEventPayload | undefined,
  isReplay: boolean | undefined,
  connectionId: string | null
): void {
  const onHook = firstHookHeardObserver.onHook
  if (
    onHook &&
    applied &&
    applied !== previousStatus &&
    isReplay !== true &&
    isWslHookRelayConnectionId(connectionId)
  ) {
    onHook(applied.payload.agentType, 'wsl', applied.paneKey)
  }
}

// Remote identity-only rows are a Pi contract; dismissed rows use a separate retained marker.
export function isValidPiProviderSessionOnly(
  providerSession: AgentProviderSessionMetadata | undefined,
  agentType: AgentType | undefined
): boolean {
  return Boolean(providerSession && agentType === 'pi' && getAgentResumeArgv('pi', providerSession))
}
