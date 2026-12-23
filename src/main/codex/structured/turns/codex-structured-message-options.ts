import * as timeout from '../../../../shared/concurrency/promise-timeout-fallback'
import {
  isCodexAppServerRequestError,
  isCodexAppServerUnsupportedError
} from '../../app-server/codex-app-server-request-error'
import { readRecord } from '../../app-server/codex-item-field-readers'
import { pickedSkillsInText } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../../shared/native-chat/native-chat-types'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import {
  StructuredAgentSessionInputNotAdmitted,
  type StructuredAgentSessionAdmitFreshInput
} from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { isBoundProviderChildExitedError } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-acquire-aborts'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import {
  CODEX_MESSAGE_CONTROL_KEYS,
  compileCodexMessageOptions,
  codexMessageInputOptions,
  type StructuredMessageSteeringInputs
} from '../../../../shared/agent-session/options/codex-message-compiler'

/** Captured fields are overrides; omitted fields inherit the native thread's state. */
export async function resolvedCodexMessageOptions(
  session: CodexSession,
  choices: AgentSessionExecutionOptions | undefined
): Promise<Readonly<Record<string, string>> | undefined> {
  if (choices === undefined) {
    return undefined
  }
  return compileCodexMessageOptions(captureCodexMessageCompilerInputs(session), choices)
}

const TIER_ADMISSION_MS = 3000

export async function updateCodexTurnServiceTier(
  sessions: ReadonlyMap<string, CodexSession>,
  input: Parameters<NonNullable<StructuredAgentSessionAdapter['updateTurnServiceTier']>>[0]
): Promise<false | { rollback: () => Promise<void> }> {
  const session = sessions.get(input.sessionId)
  const { turnId, serviceTier } = input
  if (!session) {
    return false
  }
  const { connection, threadId, runningTier: previous } = session
  const previousTier =
    previous?.turnId === turnId
      ? previous.serviceTier
      : (session.appliedTurnOptions?.serviceTier ?? session.appliedTurnInputOptions?.serviceTier)
  const current = () =>
    sessions.get(input.sessionId) === session &&
    !session.ended &&
    session.connection === connection &&
    !connection.closed &&
    session.threadId === threadId &&
    session.fence === input.fence &&
    session.acquisitionGeneration === input.acquisitionGeneration &&
    session.activeTurnIds?.size === 1 &&
    session.activeTurnIds.has(turnId) &&
    !session.abortedTurnIds?.has(turnId)
  if (!previousTier || !current()) {
    return false
  }

  const apply = async (tier: string) => {
    try {
      const params = { threadId, turnId, serviceTier: tier }
      const reply = await connection.request('turn/settings/update', params)
      const { status } = readRecord(reply)
      return status === 'applied' || status === 'targetUnavailable' ? status : 'unknown'
    } catch (error) {
      return isCodexAppServerRequestError(error) || isCodexAppServerUnsupportedError(error)
        ? 'refused'
        : 'unknown'
    }
  }

  const pending = { turnId, serviceTier: null }
  const applied = { turnId, serviceTier }
  session.runningTier = pending
  const stillPending = () => session.runningTier === pending && current()
  // Once admission has returned there may be no more writes to wake the queue.
  let background = false
  const confirmedPrevious = () => {
    session.runningTier = previous
    if (background) {
      input.onTierRestored?.()
    }
  }
  const restore = async () => {
    if (stillPending() && (await apply(previousTier)) === 'applied' && stillPending()) {
      confirmedPrevious()
    }
  }
  // Bound admission separately so a late acknowledgement can still trigger compensation.
  const request = apply(serviceTier).then((status) => {
    if ((status === 'refused' || status === 'targetUnavailable') && stillPending()) {
      confirmedPrevious()
    }
    return status === 'applied'
  })
  const result = await timeout.withTimeoutResult(request, TIER_ADMISSION_MS)
  if (!result.ok) {
    background = true
    void request.then((changed) => (changed ? restore() : undefined))
    return false
  }
  if (!result.value || !stillPending()) {
    return false
  }
  session.runningTier = applied
  return {
    rollback: async () => {
      if (session.runningTier === applied && current()) {
        session.runningTier = pending
        background = true
        await timeout.withTimeoutResult(restore(), TIER_ADMISSION_MS)
      }
    }
  }
}

function tierUnconfirmed(session: CodexSession): boolean {
  const tier = session.runningTier
  return tier?.serviceTier === null && session.activeTurnIds?.has(tier.turnId) === true
}

function withRunningTier(session: CodexSession, options: AgentSessionExecutionOptions | undefined) {
  const tier = session.runningTier
  return tier && tier.serviceTier !== null && session.activeTurnIds?.has(tier.turnId)
    ? { ...options, serviceTier: tier.serviceTier }
    : { ...options }
}

/** Intent belongs to this exact acquisition; catalog/readback differences are not send barriers. */
export function readCodexAppliedInputOptions(
  session: CodexSession | undefined,
  input: {
    fence: number
    acquisitionGeneration: string | null
    next: AgentSessionExecutionOptions | undefined
  }
): { active: AgentSessionExecutionOptions; next: AgentSessionExecutionOptions } | null {
  if (
    !session ||
    session.ended ||
    session.connection.closed ||
    session.fence !== input.fence ||
    session.acquisitionGeneration !== input.acquisitionGeneration ||
    !session.appliedTurnInputOptions ||
    tierUnconfirmed(session)
  ) {
    return null
  }
  const active = withRunningTier(session, session.appliedTurnInputOptions)
  const requested = input.next ?? Object.fromEntries(session.options)
  return { active, next: codexMessageInputOptions(requested, active, session.appliedTurnOptions) }
}

/** An exact child-bound observation, with candidate-independent compiler inputs. */
export function readCodexMessageSteeringInputs(
  session: CodexSession | undefined,
  input: { fence: number; acquisitionGeneration: string | null }
): StructuredMessageSteeringInputs {
  if (
    !session ||
    session.ended ||
    session.connection.closed ||
    session.fence !== input.fence ||
    session.acquisitionGeneration !== input.acquisitionGeneration ||
    !session.appliedTurnInputOptions
  ) {
    return { kind: 'codex-unavailable' }
  }
  if (tierUnconfirmed(session)) {
    return { kind: 'codex-tier-unknown' }
  }
  const defaults: Record<string, string> = {}
  for (const key of [...CODEX_MESSAGE_CONTROL_KEYS, 'fastMode']) {
    const value = session.options.get(key)
    if (value !== undefined) {
      defaults[key] = value
    }
  }
  return {
    kind: 'codex',
    compiler: {
      defaults,
      active: withRunningTier(session, session.appliedTurnOptions),
      activeInput: withRunningTier(session, session.appliedTurnInputOptions)
    }
  }
}

/** Revalidate outside host ordering and re-enter for the final synchronous start or steer. */
function withPickedSkillRefresh(
  session: CodexSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0]
): StructuredAgentSessionAdmitFreshInput | undefined {
  const { skillReport } = session
  if (!skillReport) {
    return input.admitFreshInput
  }
  let budget = 3_000
  let attempted: number | undefined
  return async (enqueue, signal, kind) => {
    for (;;) {
      let refresh = false
      const write: Parameters<StructuredAgentSessionAdmitFreshInput>[0] = (mode, inherit, body) => {
        const picks = (body ?? input.body).skills
        const generation = skillReport.pendingGeneration(picks)
        if (
          budget > 0 &&
          generation !== undefined &&
          generation > 0 &&
          generation !== attempted &&
          picks?.length
        ) {
          refresh = true
          attempted = generation
          return { kind: 'prepare' }
        }
        return enqueue(mode, inherit, body)
      }
      const admission = input.admitFreshInput
        ? await input.admitFreshInput(write, signal, kind)
        : write(
            (kind === 'steer' ? session.permissions?.appliedMode : undefined) ??
              session.permissions?.acquiredMode ??
              'ask',
            false
          )
      if (!refresh || admission.kind !== 'prepare') {
        return admission
      }
      input.signal?.throwIfAborted()
      const start = performance.now()
      await waitForPromiseWithSignal(
        timeout.withTimeout(skillReport.refresh(), budget, undefined),
        input.signal
      )
      budget -= performance.now() - start
    }
  }
}

/** Check the live binding after options settle and again whenever the provider is about to write. */
export async function prepareCodexMessageDispatch(
  session: CodexSession,
  input: Parameters<StructuredAgentSessionAdapter['dispatch']>[0],
  registered: () => boolean
) {
  const checkAbort = () => {
    if (input.signal?.aborted) {
      const fact = isBoundProviderChildExitedError(input.signal.reason)
        ? (input.signal.reason.failure ?? agentSessionFailureFact('providerExited'))
        : agentSessionFailureFact('cancelled')
      throw new StructuredAgentSessionInputNotAdmitted({
        state: 'rejected',
        ...codexDispatchRejection({ ...fact, neverReachedAgent: true })
      })
    }
  }
  await input.beforeDispatch?.()
  checkAbort()
  input.onInputPreparation?.()
  const turnOptions = await waitForPromiseWithSignal(
    resolvedCodexMessageOptions(session, input.executionOptions),
    input.signal
  ).catch((error: unknown) => {
    checkAbort()
    throw error
  })
  checkAbort()
  return {
    ...input,
    turnOptions,
    admitFreshInput: withPickedSkillRefresh(session, input),
    isCurrent: () =>
      registered() &&
      !session.ended &&
      session.fence === input.fence &&
      input.isCurrent?.() !== false
  }
}

export function turnInputFor(
  host: CodexTurnHost,
  body: AgentJournalMessageItem,
  /** Leads the person's words, as the first text Codex reads. */
  mcpAppContext?: string
): Record<string, unknown>[] {
  const input: Record<string, unknown>[] = mcpAppContext
    ? [{ type: 'text', text: mcpAppContext }]
    : []
  let text = ''
  for (const block of body.blocks as NativeChatBlock[]) {
    if (block.type === 'text' && block.text.length > 0) {
      input.push({ type: 'text', text: block.text })
      text += `${block.text}\n`
    } else if (block.type === 'image-ref' && block.path) {
      input.push({ type: 'localImage', path: block.path })
    } else if (block.type === 'image-ref' && block.url) {
      input.push({ type: 'image', url: block.url })
    }
  }
  // Unknown skill paths suppress plain $name resolution, so send only loaded files when known.
  for (const skill of pickedSkillsInText(text, body.skills ?? [])) {
    if (host.skillReport?.hasSkillPath(skill.path) !== false) {
      input.push({ type: 'skill', name: skill.name, path: skill.path })
    }
  }
  return input
}
