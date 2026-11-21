import { AGENT_SESSION_GOAL_CONTROL_COPY } from '../../../../shared/agent-session/view/agent-session-goal-control-copy'
import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import { throwIfSignalAborted } from '../../../../shared/concurrency/abort-signal-reason'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { CodexAppliedSettings } from './codex-structured-applied-settings'
import { codexThreadModel } from '../launch/codex-thread-model-selection'

/** Work that starts without turn/start must install the picked model and effort itself. */
export async function installCodexRequestedSettings(
  session: CodexSession,
  input: { fence: number; executionOptions?: AgentSessionExecutionOptions; signal?: AbortSignal },
  timeoutMs: number | undefined,
  current: () => boolean,
  awaitEcho = true
): ReturnType<CodexAppliedSettings['install']> {
  const generation = session.acquisitionGeneration
  const { model: selectedModel, effort } = input.executionOptions ?? {}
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
    const model =
      selectedModel === undefined
        ? undefined
        : codexThreadModel(selectedModel, session.selectedModelProvider)
    const requested = {
      ...(model !== undefined ? { model } : {}),
      ...(effort !== undefined ? { effort } : {})
    }
    // Turn input keeps the picked provider-qualified id; the thread setting takes the bare model.
    const requestedInput =
      selectedModel === undefined ? requested : { ...requested, model: selectedModel }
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
          session.appliedTurnInputOptions = { ...invalidatedInput, ...requestedInput }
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
          if (requestedInput[key] !== undefined && requestedInput[key] !== knownInput[key]) {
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
