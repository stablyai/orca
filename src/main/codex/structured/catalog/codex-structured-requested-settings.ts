import { AGENT_SESSION_GOAL_CONTROL_COPY } from '#shared/agent-session/view/agent-session-goal-control-copy'
import type { AgentSessionExecutionOptions } from '#shared/agent-session/options/protocol/agent-session-execution-options'
import { throwIfSignalAborted } from '#shared/concurrency/abort-signal-reason'
import type { CodexSession } from '../session-lifecycle/codex-structured-session-state'
import type { CodexAppliedSettings } from './codex-structured-applied-settings'
import { codexThreadModel } from '../launch/codex-thread-model-selection'
import { codexTurnRequestOptions } from './codex-structured-service-tier'

/** Work that starts without turn/start must install the picked model, effort and mode itself. */
export async function installCodexRequestedSettings(
  session: CodexSession,
  input: {
    fence: number
    executionOptions?: AgentSessionExecutionOptions
    interactionMode?: AgentSessionExecutionOptions['interactionMode']
    signal?: AbortSignal
  },
  timeoutMs: number | undefined,
  current: () => boolean,
  awaitEcho = true
): ReturnType<CodexAppliedSettings['install']> {
  const generation = session.acquisitionGeneration
  const { model, effort } = input.executionOptions ?? {}
  const picked = {
    ...(model !== undefined ? { model } : {}),
    ...(effort !== undefined ? { effort } : {})
  }
  const requested = codexTurnRequestOptions(session, picked)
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
      {
        ...(effort !== undefined ? { effort: undefined } : {}),
        ...requested,
        ...(model !== undefined
          ? { model: codexThreadModel(model, session.selectedModelProvider) }
          : {}),
        // Not recorded as applied here: a running turn keeps its mode, and the next one records its own.
        ...(input.interactionMode && session.appliedSettings.interactionModeKnown
          ? { interactionMode: input.interactionMode }
          : {})
      },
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
          session.appliedTurnInputOptions = { ...invalidatedInput, ...picked }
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
          if (picked[key] !== undefined && picked[key] !== knownInput[key]) {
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
