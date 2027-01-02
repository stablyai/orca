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
  unboundCodexStop?: unknown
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
  unboundCodexStop?: true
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

type RemoteEnvelopeFacts = Omit<RemoteAgentStatusEnvelope, 'paneKey' | 'payload'>

const MAX_CONTINUED_SESSION_ID_LENGTH = 256

function isSpooledAgeMs(value: unknown): value is number {
  return (
    typeof value === 'number' &&
    Number.isSafeInteger(value) &&
    value >= 0 &&
    value <= AGENT_HOOK_SPOOL_MAX_AGE_MS
  )
}

function trimmedText(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() || undefined : undefined
}

export function resolveRemoteEvidenceObservedAt(
  envelope: Pick<RemoteAgentStatusEnvelope, 'evidenceAgeMs' | 'spooledAgeMs' | 'isReplay'>
): number | undefined | null {
  const { evidenceAgeMs: age, spooledAgeMs, isReplay } = envelope
  if (
    (age !== undefined && (typeof age !== 'number' || !Number.isSafeInteger(age) || age < 0)) ||
    (spooledAgeMs !== undefined && (isReplay !== true || !isSpooledAgeMs(spooledAgeMs)))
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

/** A live Claude SessionStart that carries on its pane's session, and the session it came from when named. */
function readOwnerSessionContinuation(
  envelope: RemoteEnvelopeFacts,
  source: AgentHookSource | undefined,
  hookEventName: string | undefined
): Pick<RemoteEnvelopeFields, 'continuesOwnerSession' | 'continuesFromSession'> {
  if (
    source !== 'claude' ||
    hookEventName !== 'SessionStart' ||
    envelope.continuesOwnerSession !== true ||
    envelope.isReplay === true
  ) {
    return {}
  }
  if (envelope.continuesFromSession === undefined) {
    return { continuesOwnerSession: true }
  }
  const continuesFromSession = trimmedText(envelope.continuesFromSession)
  // Fail closed when a peer names an invalid session instead of falling back.
  return continuesFromSession && continuesFromSession.length <= MAX_CONTINUED_SESSION_ID_LENGTH
    ? { continuesOwnerSession: true, continuesFromSession }
    : {}
}

function readProviderPromptId(
  value: unknown,
  source: AgentHookSource | undefined
): string | undefined {
  if (source === 'claude') {
    return normalizeClaudePromptId(value)
  }
  return source === 'grok' ? normalizeGrokPromptId(value) : undefined
}

function readHostTurnEnd({
  turnEndedAt,
  turnEndDisposition
}: RemoteEnvelopeFacts): HostTurnEndFacts {
  return {
    ...(isTurnEndedAt(turnEndedAt) ? { turnEndedAt } : {}),
    ...(isTurnEndDisposition(turnEndDisposition) ? { turnEndDisposition } : {})
  }
}

/** Live hooks settle their own requests, except a batch end, which lists the requests it resolved; retained settlements repair replay gaps. */
function readEnvelopeSettledRequests({
  claudeSettledRequests,
  hookEventName,
  isReplay
}: RemoteEnvelopeFacts): RemoteEnvelopeFields['claudeSettledRequests'] {
  if (isReplay === true) {
    return readClaudeSettledRequests(claudeSettledRequests)
  }
  return hookEventName === 'PostToolBatch'
    ? readClaudeSettledRequests(claudeSettledRequests, Number.POSITIVE_INFINITY)
    : undefined
}

export function normalizeRemoteEnvelopeFields(envelope: RemoteEnvelopeFacts): RemoteEnvelopeFields {
  const source = isAgentHookSource(envelope.source) ? envelope.source : undefined
  const hookEventName = trimmedText(envelope.hookEventName)
  const fromClaude = source === 'claude'
  const isLive = envelope.isReplay !== true
  const { compactTrigger, spooledAgeMs } = envelope
  const { continuesOwnerSession, continuesFromSession } = readOwnerSessionContinuation(
    envelope,
    source,
    hookEventName
  )
  return {
    hookEventName,
    source,
    unboundCodexStop:
      source === 'codex' && hookEventName === 'Stop' && envelope.unboundCodexStop === true
        ? true
        : undefined,
    providerPromptId: readProviderPromptId(envelope.providerPromptId, source),
    grokPromptBoundary:
      source === 'grok' && envelope.grokPromptBoundary === true ? true : undefined,
    opensTurn: fromClaude && envelope.opensTurn === true && isLive ? true : undefined,
    continuesOwnerSession,
    continuesFromSession,
    hostTurnEnd: readHostTurnEnd(envelope),
    compactTrigger:
      fromClaude && (compactTrigger === 'manual' || compactTrigger === 'auto')
        ? compactTrigger
        : undefined,
    worktreeId:
      envelope.worktreeId === undefined ? undefined : envelope.worktreeId.trim() || undefined,
    promptInteractionKey: trimmedText(envelope.promptInteractionKey),
    toolUseId: trimmedText(envelope.toolUseId),
    pluginOriginToolRequest:
      fromClaude && envelope.pluginOriginToolRequest === true ? true : undefined,
    claudeSettledRequests: fromClaude ? readEnvelopeSettledRequests(envelope) : undefined,
    toolAgentId: trimmedText(envelope.toolAgentId),
    teammateName: trimmedText(envelope.teammateName),
    toolAgentType: trimmedText(envelope.toolAgentType),
    providerSession: normalizeAgentProviderSession(envelope.providerSession) ?? undefined,
    agentPresence: readAgentProcessPresence(envelope.agentPresence),
    // A relayed quit hook retires the pane's resume as a local one does; older relays omit it.
    endedByUser: envelope.endedByUser === true && isLive ? true : undefined,
    ...(!isLive && isSpooledAgeMs(spooledAgeMs) ? { spooledAgeMs } : {})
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
