import {
  agentSessionFailureFact,
  providerDiagnostic
} from '../../../shared/agent-session/failures/agent-session-failure'
import { AgentSessionStartFailure } from '../../native-chat/agent-session-wire/startup/structured-agent-session-start-failure'
import type { AcpConversationBackend } from '../launch/acp-launch-contract'
import type { AcpStructuredLaunch } from '../launch/acp-structured-launch-resolution'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import { AcpAuthRequiredError, isAcpAuthenticateFailure } from '../transport/acp-errors'
import { applyAcpSessionOption, type AcpOptionWriteBound } from './acp-session-option-write'
import type { AcpStructuredOptions } from './acp-structured-options'

/** Restore the chat's intended model on a sign-in replacement or fail start before linking it. */
export async function restoreAcpReplacementModel(
  launch: AcpStructuredLaunch,
  connection: AcpStructuredConnection,
  options: AcpStructuredOptions,
  backend: AcpConversationBackend,
  bound: AcpOptionWriteBound
): Promise<string | undefined> {
  const { spec } = launch
  const intended = launch.intendedOptions?.model ?? backend.recordedModel?.(launch.resume?.cursor)
  if (!intended) {
    return undefined
  }
  const listed = options.read().models
  const split = spec.dialect.listedSelection?.(
    {
      model: intended,
      ...(launch.intendedOptions?.effort ? { effort: launch.intendedOptions.effort } : {})
    },
    listed
  )
  const targetModel = split?.model ?? intended
  const targetEffort = split?.effort ?? launch.intendedOptions?.effort
  const entry = listed.find((model) => model.id === targetModel)
  const label =
    entry && targetEffort ? `${entry.label} (${targetEffort})` : (entry?.label ?? intended)
  const unavailable = (cause?: unknown) =>
    new AgentSessionStartFailure(
      cause ?? new Error(`${spec.agent} could not use ${label}`),
      'never',
      agentSessionFailureFact('modelUnavailable', { detail: providerDiagnostic(label, 'log') })
    )
  const listedEfforts = entry?.effortsKnown !== false ? (entry?.efforts ?? []) : []
  if (
    !entry ||
    (targetEffort !== undefined &&
      listedEfforts.length > 0 &&
      !listedEfforts.some((effort) => effort.value === targetEffort))
  ) {
    throw unavailable()
  }
  const apply = async (key: 'model' | 'effort', value: string): Promise<void> => {
    try {
      await applyAcpSessionOption({ spec, connection, options }, { key, value }, bound)
    } catch (error) {
      if (
        bound.signal?.aborted ||
        connection.exited ||
        connection.closed ||
        error instanceof AcpAuthRequiredError ||
        isAcpAuthenticateFailure(error)
      ) {
        throw error
      }
      throw unavailable(error)
    }
    if (options.read().current[key] !== value) {
      throw unavailable()
    }
  }
  if (options.read().current.model !== targetModel) {
    await apply('model', targetModel)
  }
  if (targetEffort !== undefined && options.refusesEffort(targetEffort)) {
    throw unavailable()
  }
  if (
    targetEffort !== undefined &&
    options.offersEffort(targetEffort) &&
    options.read().current.effort !== targetEffort
  ) {
    await apply('effort', targetEffort)
  }
  return options.concreteModelId()
}
