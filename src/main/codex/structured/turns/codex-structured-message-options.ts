import { pickedSkillsInText } from '../../../../shared/agent-session/requests/structured-agent-session-send-mutation'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatBlock } from '../../../../shared/native-chat/native-chat-types'
import type { CodexTurnHost } from './codex-structured-turn-contract'
import { waitForPromiseWithSignal } from '../../../../shared/concurrency/abort-signal-reason'
import { StructuredAgentSessionInputNotAdmitted } from '../../../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import { isBoundProviderChildExitedError } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-acquire-aborts'
import { agentSessionFailureFact } from '../../../../shared/agent-session/failures/agent-session-failure'
import { codexDispatchRejection } from './codex-structured-turn-end-settlement'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import { captureCodexMessageCompilerInputs } from '../catalog/codex-structured-service-tier'
import {
  compileCodexMessageOptions,
  codexMessageInputOptions,
  type StructuredMessageSteeringInputs
} from '../../../../shared/agent-session/options/codex-message-compiler'

export function resolvedCodexGoalSettings(
  _session: CodexSession,
  choices: AgentSessionExecutionOptions = {}
) {
  return {
    ...(choices.model !== undefined ? { model: choices.model } : {}),
    ...(choices.effort !== undefined ? { effort: choices.effort } : {})
  }
}

/** Apply the picked model/effort before a request that, unlike turn/start, carries none itself. */
export async function installCodexSelectedSettings(
  session: CodexSession,
  input: { fence: number; executionOptions?: AgentSessionExecutionOptions; signal?: AbortSignal },
  timeoutMs: number | undefined,
  current: () => boolean
): Promise<{ ok: true } | { ok: false; rejected: string }> {
  const generation = session.acquisitionGeneration
  const requested = resolvedCodexGoalSettings(session, input.executionOptions)
  let previousApplied = session.appliedTurnOptions
  let previousInput = session.appliedTurnInputOptions
  let invalidatedApplied: CodexSession['appliedTurnOptions']
  let invalidatedInput: CodexSession['appliedTurnInputOptions']
  const ownsAcquisition = () =>
    current() &&
    !session.ended &&
    !session.connection.closed &&
    session.fence === input.fence &&
    session.acquisitionGeneration === generation
  const installed = await session.appliedSettings?.install(
    session.connection,
    session.threadId,
    requested,
    timeoutMs,
    input.signal,
    () => {
      if (!ownsAcquisition()) {
        return
      }
      if (session.appliedTurnOptions === invalidatedApplied) {
        session.appliedTurnOptions = { ...invalidatedApplied, ...requested }
      }
      if (session.appliedTurnInputOptions === invalidatedInput) {
        session.appliedTurnInputOptions = { ...invalidatedInput, ...requested }
      }
    },
    () => {
      if (!ownsAcquisition()) {
        return
      }
      if (session.appliedTurnOptions === invalidatedApplied) {
        session.appliedTurnOptions = previousApplied
      }
      if (session.appliedTurnInputOptions === invalidatedInput) {
        session.appliedTurnInputOptions = previousInput
      }
    },
    () => {
      previousApplied = session.appliedTurnOptions
      previousInput = session.appliedTurnInputOptions
      const known = { ...previousApplied }
      const knownInput = { ...previousInput }
      for (const key of ['model', 'effort'] as const) {
        if (requested[key] !== undefined && requested[key] !== known[key]) {
          delete known[key]
        }
        if (requested[key] !== undefined && requested[key] !== knownInput[key]) {
          delete knownInput[key]
        }
      }
      invalidatedApplied = known
      invalidatedInput = knownInput
      session.appliedTurnOptions = invalidatedApplied
      session.appliedTurnInputOptions = invalidatedInput
    }
  )
  return installed ?? { ok: true }
}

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
    !session.appliedTurnInputOptions
  ) {
    return null
  }
  const active = session.appliedTurnInputOptions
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
  return { kind: 'codex', compiler: captureCodexMessageCompilerInputs(session) }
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
