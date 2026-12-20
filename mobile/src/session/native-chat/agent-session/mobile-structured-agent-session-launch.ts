import { translate } from '../../../i18n/mobile-i18n'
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
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../../src/shared/agent-launch/catalog/tui-agent-display-names'
import { hasRuntimeRpcErrorCode } from '../../../../../src/shared/remote-runtime/rpc/runtime-rpc-error-code'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'
import {
  structuredAgentSessionCreate,
  structuredAgentSupportProbe
} from './mobile-structured-create-operations'
import { rememberMobileCreatedStructuredSession } from './mobile-created-structured-sessions'

// Partial: the reply is read before it is checked.
type StructuredCreateSupport = Partial<StructuredAgentCreateSupportReply>

const SELECTOR_NOT_RESOLVABLE_CODE = 'selector_not_found'
const CREATE_SUPPORT_RETRY_DELAYS_MS: readonly number[] = [50, 150, 300]

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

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
export type MobileStructuredResumePreflight = {
  providerSessionId: string
  closingPaneKeys?: string[]
}

function unknownCreateResult(agent: TuiAgent, error: unknown): MobileStructuredAgentCreateResult {
  const message = error instanceof Error ? error.message.trim() : ''
  return { kind: 'unknown', message: message || unconfirmedMessage(agent) }
}

const unconfirmedMessage = (agent: TuiAgent): string =>
  translate(
    'chat.agentSession.launchUnconfirmed',
    'The {{agent}} chat result could not be confirmed.',
    { agent: TUI_AGENT_DISPLAY_NAMES[agent] }
  )

const probeUnansweredMessage = (): string =>
  translate(
    'chat.agentSession.hostUnanswered',
    'The host didn’t answer. Reconnect, then try again.'
  )

const failedMessage = (agent: TuiAgent): string =>
  translate('chat.agentSession.launchFailed', 'Could not open {{agent}} chat.', {
    agent: TUI_AGENT_DISPLAY_NAMES[agent]
  })

// Only definitive refusal permits failure/fallback; uncertain creates may already own a session and must not create a sibling.
function classifyCreateRefusal(
  agent: TuiAgent,
  code: string,
  message: string,
  refusal?: AgentSessionRefusalReference,
  definitive = false
): MobileStructuredAgentCreateResult {
  if (!definitive && !isDefinitiveAgentSessionCreateRefusal(code)) {
    return unknownCreateResult(agent, new Error(message))
  }
  return {
    kind: 'failed',
    message: message || failedMessage(agent),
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
      await delay(retryDelayMs)
      continue
    }
    const retryDelayMs = CREATE_SUPPORT_RETRY_DELAYS_MS[attempt]
    if (
      retryDelayMs !== undefined &&
      hasRuntimeRpcErrorCode(supportResponse, SELECTOR_NOT_RESOLVABLE_CODE)
    ) {
      await delay(retryDelayMs)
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
  const refusal = forkFrom ? null : await createSupportRefusal(client, worktree, agent)
  // A fork's recap or placed copy needs a newer host; an unanswered probe must not say it is older.
  if (refusal?.unanswered && (firstMessageText || resumeFrom)) {
    return { kind: 'failed', message: probeUnansweredMessage() }
  }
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
  agent: TuiAgent,
  source: CreateSource = {},
  tabPlacement?: StructuredAgentSessionCreateParams['tabPlacement'],
  firstMessageText?: string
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
      return unknownCreateResult(agent, retryError)
    }
  }

  // Inspect malformed replies as unconfirmed rather than classifying them as refusals.
  if (!response || typeof response !== 'object' || typeof response.ok !== 'boolean') {
    return unknownCreateResult(agent, new Error(unconfirmedMessage(agent)))
  }
  if (!response.ok) {
    const error = response.error as { code?: unknown; message?: unknown } | null | undefined
    if (
      !error ||
      typeof error !== 'object' ||
      typeof error.code !== 'string' ||
      typeof error.message !== 'string'
    ) {
      return unknownCreateResult(agent, new Error(unconfirmedMessage(agent)))
    }
    return classifyCreateRefusal(agent, error.code, error.message)
  }
  const result = response.result as AgentSessionMutationResult<AgentSessionAttachResult>
  if (!result || typeof result !== 'object' || typeof result.ok !== 'boolean') {
    return unknownCreateResult(agent, new Error(unconfirmedMessage(agent)))
  }
  if (!result.ok) {
    if (
      !result.refusal ||
      typeof result.refusal !== 'object' ||
      typeof result.refusal.code !== 'string' ||
      typeof result.refusal.message !== 'string'
    ) {
      return unknownCreateResult(agent, new Error(unconfirmedMessage(agent)))
    }
    const refusedBeforeCommit =
      !priorCreateOutcomeUnknown && result.refusal.createAttemptRefusedBeforeCommit === true
    if (
      forkFrom &&
      refusedBeforeCommit &&
      (isAgentSessionForkSourceAdmissionRefusal(result.refusal) ||
        isAgentSessionCreateAdmissionRefusal(result.refusal))
    ) {
      return {
        kind: 'failed',
        message:
          agentSessionForkSourceFailureWords(
            result.refusal.message,
            TUI_AGENT_DISPLAY_NAMES[agent],
            sayMobileAgentSessionFailure
          ) ?? result.refusal.message
      }
    }
    return classifyCreateRefusal(
      agent,
      result.refusal.code,
      result.refusal.message,
      readAgentSessionRefusalReference(result.refusal),
      // A resume refused before commit created nothing, so it says why rather than "unconfirmed".
      !!resumeFrom && refusedBeforeCommit && isAgentSessionCreateAdmissionRefusal(result.refusal)
    )
  }
  if (
    !result.value ||
    typeof result.value.sessionId !== 'string' ||
    !result.value.sessionId.trim()
  ) {
    return unknownCreateResult(agent, new Error(unconfirmedMessage(agent)))
  }
  return { kind: 'created', sessionId: result.value.sessionId }
}
