import { agentSessionForkSourceFailureWords } from '../../../../../src/shared/agent-session/failures/agent-session-fork-source-failure-words'
import { sayMobileAgentSessionFailure } from './agent-session-failure-copy'
import type { TuiAgent } from '../../../../../src/shared/agent-launch/catalog/tui-agent'
import type {
  AgentSessionAttachResult,
  AgentSessionMutationResult
} from '../../../../../src/shared/agent-session/agent-session-wire'
import {
  isDefinitiveAgentSessionCreateRefusal,
  isAgentSessionForkSourceAdmissionRefusal,
  isAgentSessionCreateAdmissionRefusal
} from '../../../../../src/shared/agent-session/failures/agent-session-definitive-refusal'
import type {
  StructuredAgentSessionCreateParams,
  StructuredAgentSessionForkSource,
  StructuredAgentSessionResumeSource
} from '../../../../../src/shared/agent-session/lifecycle/operations/structured-agent-session-create'
import { createParamsFor, type CreateSource } from './mobile-structured-agent-session-create-params'
import { readAgentSessionErrorRefusal } from '../../../../../src/shared/agent-session/failures/agent-session-write-failure'
import {
  readAgentSessionRefusalReference,
  type AgentSessionRefusalReference
} from '../../../../../src/shared/agent-session/failures/agent-session-wire-refusals'
import type { StructuredAgentCreateSupportReply } from '../../../../../src/shared/agent-session/lifecycle/operations/structured-agent-create-support-reply'
import { isTuiAgent } from '#shared/agent-launch/catalog/tui-agent-config'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { formatAgentTypeLabel } from '#shared/agent-status/presentation/agent-type-label'
import { hasRuntimeRpcErrorCode } from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  structuredAgentSessionCreate,
  structuredAgentSupportProbe
} from './mobile-structured-create-operations'
import {
  failedMessage,
  offlineRefusalMessage,
  probeUnansweredMessage,
  unconfirmedMessage
} from './mobile-structured-launch-messages'
import { rememberMobileCreatedStructuredSession } from './mobile-created-structured-sessions'
import { sleep } from '../../../../../src/shared/timers/sleep'

// Partial: the reply is read before it is checked.
type StructuredCreateSupport = Partial<StructuredAgentCreateSupportReply>

const SELECTOR_NOT_RESOLVABLE_CODE = 'selector_not_found'
const CREATE_SUPPORT_RETRY_DELAYS_MS: readonly number[] = [50, 150, 300]

export type MobileStructuredAgentLaunchResult =
  | { kind: 'created'; sessionId: string }
  | {
      kind: 'unsupported'
      reason?: StructuredCreateSupport['reason']
      refusal?: AgentSessionRefusalReference
      /** The probe got no answer: a lost connection, not a host that lacks support. */
      unanswered?: true
    }
  | { kind: 'failed'; message: string; refusal?: AgentSessionRefusalReference }
  | { kind: 'unknown'; message: string }

/** What `agentSession.create` alone can answer; only the createSupport probe yields `unsupported`. */
type MobileStructuredAgentCreateResult = Exclude<
  MobileStructuredAgentLaunchResult,
  { kind: 'unsupported' }
>

/** What createSupport is asked about resuming: whether another terminal still runs it, apart from
 *  the panes the phone closes first. */
type MobileStructuredResumePreflight = {
  providerSessionId: string
  closingPaneKeys?: string[]
}

function unknownCreateResult(
  agent: string,
  error: unknown,
  agentLabel?: string
): MobileStructuredAgentCreateResult {
  const message = error instanceof Error ? error.message.trim() : ''
  return { kind: 'unknown', message: message || unconfirmedMessage(agent, agentLabel) }
}

// Only definitive refusal permits failure/fallback; uncertain creates may already own a session and must not create a sibling.
function classifyCreateRefusal(
  agent: string,
  code: string,
  message: string,
  refusal?: AgentSessionRefusalReference,
  definitive = false,
  agentLabel?: string
): MobileStructuredAgentCreateResult {
  if (!definitive && !isDefinitiveAgentSessionCreateRefusal(code)) {
    return unknownCreateResult(agent, new Error(message), agentLabel)
  }
  return {
    kind: 'failed',
    message: offlineRefusalMessage(refusal) ?? (message || failedMessage(agent, agentLabel)),
    ...(refusal ? { refusal } : {})
  }
}

/** Null when the host admits a new chat here; otherwise the unsupported result to return. */
async function createSupportRefusal(
  client: RpcClient,
  worktree: string,
  agent: TuiAgent,
  resumeFrom?: MobileStructuredResumePreflight
): Promise<Extract<MobileStructuredAgentLaunchResult, { kind: 'unsupported' }> | null> {
  let supportResponse
  for (let attempt = 0; ; attempt += 1) {
    try {
      supportResponse = await structuredAgentSupportProbe.request(client, {
        worktree,
        agent,
        ...(resumeFrom ? { resumeFrom } : {})
      })
    } catch (error) {
      const retryDelayMs = CREATE_SUPPORT_RETRY_DELAYS_MS[attempt]
      if (!hasRuntimeRpcErrorCode(error, SELECTOR_NOT_RESOLVABLE_CODE)) {
        return { kind: 'unsupported', unanswered: true }
      }
      if (retryDelayMs === undefined) {
        return { kind: 'unsupported' }
      }
      await sleep(retryDelayMs)
      continue
    }
    const retryDelayMs = CREATE_SUPPORT_RETRY_DELAYS_MS[attempt]
    if (
      retryDelayMs !== undefined &&
      hasRuntimeRpcErrorCode(supportResponse, SELECTOR_NOT_RESOLVABLE_CODE)
    ) {
      await sleep(retryDelayMs)
      continue
    }
    break
  }
  if (
    !supportResponse ||
    typeof supportResponse !== 'object' ||
    typeof supportResponse.ok !== 'boolean'
  ) {
    return { kind: 'unsupported' }
  }
  if (!supportResponse.ok) {
    const refusal = readAgentSessionErrorRefusal(supportResponse.error)
    return refusal ? { kind: 'unsupported', refusal } : { kind: 'unsupported' }
  }
  const support = supportResponse.result as StructuredCreateSupport | null
  if (!support || typeof support !== 'object' || support.supported !== true) {
    return { kind: 'unsupported', reason: support?.reason }
  }
  return null
}

export async function createMobileStructuredAgentSession(
  client: RpcClient,
  worktreeId: string,
  agent: TuiAgent,
  /** Sent only to a host advertising forks; skips createSupport like forkMobileStructuredAgentSession. */
  forkFrom?: StructuredAgentSessionForkSource,
  /** Sent only to a host advertising create placement; the replay keeps it. */
  tabPlacement?: StructuredAgentSessionCreateParams['tabPlacement'],
  /** Sent only to a host advertising create messages: the chat's first prompt. */
  firstMessageText?: string,
  /** A transcript already placed on this host, e.g. a chat copied from another host. */
  resumeFrom?: StructuredAgentSessionResumeSource
): Promise<MobileStructuredAgentLaunchResult> {
  const worktree = `id:${worktreeId}`
  const probed = forkFrom ? null : await createSupportRefusal(client, worktree, agent)
  const forkChat = Boolean(firstMessageText || resumeFrom)
  // A fork's recap or placed copy needs a newer host; an unanswered probe must not say it is older.
  if (probed?.unanswered && forkChat) {
    return { kind: 'failed', message: probeUnansweredMessage() }
  }
  // The probe answers a phone with the host's launch default; a fork's Chat was picked outright, and
  // create still refuses a client that can't read the agent's chats.
  const refusal =
    forkChat &&
    probed?.refusal?.code === 'structured_agent_session_unsupported' &&
    probed.refusal.details?.reason === 'clientCapabilityMissing'
      ? null
      : probed
  return (
    refusal ??
    requestStructuredAgentSessionCreate(
      client,
      worktree,
      agent,
      { ...(forkFrom ? { forkFrom } : {}), ...(resumeFrom ? { resumeFrom } : {}) },
      tabPlacement,
      firstMessageText
    )
  )
}

/** Starts a custom ACP chat directly via `agentSession.create`, without terminal fallback. */
export function createMobileCustomStructuredAgentSession(
  client: RpcClient,
  worktreeId: string,
  agent: string,
  options?: {
    agentLabel?: string
    tabPlacement?: StructuredAgentSessionCreateParams['tabPlacement']
  }
): Promise<MobileStructuredAgentCreateResult> {
  return requestStructuredAgentSessionCreate(
    client,
    `id:${worktreeId}`,
    agent,
    {},
    options?.tabPlacement,
    undefined,
    options?.agentLabel
  )
}

/** Asks the host whether a chat may take over a terminal's conversation, before anything closes. */
export function preflightMobileStructuredAgentResume(
  client: RpcClient,
  worktreeId: string,
  agent: TuiAgent,
  resumeFrom: MobileStructuredResumePreflight
): Promise<Extract<MobileStructuredAgentLaunchResult, { kind: 'unsupported' }> | null> {
  return createSupportRefusal(client, `id:${worktreeId}`, agent, resumeFrom)
}

/** A chat that takes over a terminal's conversation (the host derives every path from its
 *  identity), or a fresh chat when `resumeFrom` is absent. */
export function resumeMobileStructuredAgentSession(
  client: RpcClient,
  worktreeId: string,
  agent: TuiAgent,
  resumeFrom: StructuredAgentSessionResumeSource | undefined,
  tabPlacement?: StructuredAgentSessionCreateParams['tabPlacement']
): Promise<MobileStructuredAgentCreateResult> {
  return requestStructuredAgentSessionCreate(
    client,
    `id:${worktreeId}`,
    agent,
    resumeFrom ? { resumeFrom } : {},
    tabPlacement
  )
}

/** Skips createSupport: a fork never falls back to a terminal, and that probe refuses phones on terminal-default hosts. */
export function forkMobileStructuredAgentSession(
  client: RpcClient,
  worktreeId: string,
  agent: TuiAgent,
  forkFrom: StructuredAgentSessionForkSource,
  /** Sent only to a host advertising create placement; the replay keeps it. */
  tabPlacement?: StructuredAgentSessionCreateParams['tabPlacement']
): Promise<MobileStructuredAgentCreateResult> {
  return requestStructuredAgentSessionCreate(
    client,
    `id:${worktreeId}`,
    agent,
    { forkFrom },
    tabPlacement
  )
}

async function requestStructuredAgentSessionCreate(
  client: RpcClient,
  worktree: string,
  agent: string,
  source: CreateSource = {},
  tabPlacement?: StructuredAgentSessionCreateParams['tabPlacement'],
  firstMessageText?: string,
  agentLabel?: string
): Promise<MobileStructuredAgentCreateResult> {
  const { forkFrom, resumeFrom } = source
  const params = createParamsFor(agent, worktree, source, tabPlacement, firstMessageText)
  rememberMobileCreatedStructuredSession(params.envelope.sessionId, worktree)
  let response
  let priorCreateOutcomeUnknown = false
  try {
    response = await structuredAgentSessionCreate.request(client, params, {
      timeoutMs: 15_000,
      budgetSpansConnect: true
    })
  } catch {
    priorCreateOutcomeUnknown = true
    // Replay the durable envelope once so a lost acknowledgement cannot create a sibling.
    try {
      response = await structuredAgentSessionCreate.request(client, params, {
        timeoutMs: 15_000,
        budgetSpansConnect: true
      })
    } catch (retryError) {
      // A second transport error cannot disprove the first attempt committed.
      return unknownCreateResult(agent, retryError, agentLabel)
    }
  }

  // Inspect malformed replies as unconfirmed rather than classifying them as refusals.
  if (!response || typeof response !== 'object' || typeof response.ok !== 'boolean') {
    return unknownCreateResult(agent, new Error(unconfirmedMessage(agent, agentLabel)), agentLabel)
  }
  if (!response.ok) {
    const error = response.error as { code?: unknown; message?: unknown } | null | undefined
    if (
      !error ||
      typeof error !== 'object' ||
      typeof error.code !== 'string' ||
      typeof error.message !== 'string'
    ) {
      return unknownCreateResult(
        agent,
        new Error(unconfirmedMessage(agent, agentLabel)),
        agentLabel
      )
    }
    return classifyCreateRefusal(agent, error.code, error.message, undefined, false, agentLabel)
  }
  const result = response.result as AgentSessionMutationResult<AgentSessionAttachResult>
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') {
    return unknownCreateResult(agent, new Error(unconfirmedMessage(agent, agentLabel)), agentLabel)
  }
  if (!result.ok) {
    if (
      !result.refusal ||
      typeof result.refusal !== 'object' ||
      typeof result.refusal.code !== 'string' ||
      typeof result.refusal.message !== 'string'
    ) {
      return unknownCreateResult(
        agent,
        new Error(unconfirmedMessage(agent, agentLabel)),
        agentLabel
      )
    }
    const refusedBeforeCommit =
      !priorCreateOutcomeUnknown && result.refusal.createAttemptRefusedBeforeCommit === true
    if (
      forkFrom &&
      refusedBeforeCommit &&
      (isAgentSessionForkSourceAdmissionRefusal(result.refusal) ||
        isAgentSessionCreateAdmissionRefusal(result.refusal))
    ) {
      const displayName =
        agentLabel?.trim() ||
        (isTuiAgent(agent) ? TUI_AGENT_DISPLAY_NAMES[agent] : formatAgentTypeLabel(agent))
      return {
        kind: 'failed',
        message:
          agentSessionForkSourceFailureWords(
            result.refusal.message,
            displayName,
            sayMobileAgentSessionFailure
          ) ?? result.refusal.message
      }
    }
    const refusal = readAgentSessionRefusalReference(result.refusal)
    return classifyCreateRefusal(
      agent,
      result.refusal.code,
      result.refusal.message,
      refusal,
      // A resume or offline project refused before commit created nothing, so it says why.
      (!!resumeFrom || offlineRefusalMessage(refusal) !== null) &&
        refusedBeforeCommit &&
        isAgentSessionCreateAdmissionRefusal(result.refusal),
      agentLabel
    )
  }
  if (
    !result.value ||
    typeof result.value.sessionId !== 'string' ||
    !result.value.sessionId.trim()
  ) {
    return unknownCreateResult(agent, new Error(unconfirmedMessage(agent, agentLabel)), agentLabel)
  }
  return { kind: 'created', sessionId: result.value.sessionId }
}
