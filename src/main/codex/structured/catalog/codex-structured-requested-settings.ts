import { AGENT_SESSION_GOAL_CONTROL_COPY } from '../../../../shared/agent-session/view/agent-session-goal-control-copy'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import {
  codexMessageInputOptions,
  compileCodexMessageOptions
} from '../../../../shared/agent-session/options/codex-message-compiler'
import { captureCodexMessageCompilerInputs } from './codex-structured-service-tier'
import {
  CODEX_THREAD_SETTING_KEYS,
  type CodexAppliedSettings
} from './codex-structured-applied-settings'

/** Work that starts without turn/start must install the picked settings itself. */
export async function installCodexRequestedSettings(
  session: CodexSession,
  input: { fence: number; executionOptions?: AgentSessionExecutionOptions; signal?: AbortSignal },
  timeoutMs: number | undefined,
  current: () => boolean,
  awaitEcho = true
): ReturnType<CodexAppliedSettings['install']> {
  const generation = session.acquisitionGeneration
  const { model, effort, serviceTier, fastMode } = input.executionOptions ?? {}
  const choices = { model, effort, serviceTier, fastMode }
  const speed =
    serviceTier !== undefined || fastMode !== undefined
      ? compileCodexMessageOptions(captureCodexMessageCompilerInputs(session), choices).serviceTier
      : undefined
  const requested = {
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {}),
    ...(speed !== undefined ? { serviceTier: speed } : {})
  }
  const requestedInput = codexMessageInputOptions(
    choices,
    session.appliedTurnInputOptions,
    requested
  )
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
  try {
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
          session.appliedTurnInputOptions = requestedInput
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
        for (const key of CODEX_THREAD_SETTING_KEYS) {
          if (requested[key] !== undefined && requested[key] !== known[key]) {
            delete known[key]
          }
          if (requestedInput[key] !== knownInput[key]) {
            delete knownInput[key]
          }
        }
        invalidatedApplied = known
        invalidatedInput = knownInput
        session.appliedTurnOptions = invalidatedApplied
        session.appliedTurnInputOptions = invalidatedInput
      },
      awaitEcho
    )
    if (installed && !installed.ok) {
      return installed
    }
    throwIfSignalAborted(input.signal)
    if (
      !current() ||
      session.ended ||
      session.fence !== input.fence ||
      session.acquisitionGeneration !== generation
    ) {
      throw new Error('codex settings acquisition ended')
    }
  } catch {
    // No follow-up write has been issued, even if the settings write is uncertain.
    return { ok: false, rejected: AGENT_SESSION_GOAL_CONTROL_COPY.settingsUnconfirmed }
  }
  return { ok: true }
}
