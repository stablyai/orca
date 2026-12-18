import type { AgentSessionExecutionOptions } from '../../../../shared/agent-session/options/protocol/agent-session-execution-options'
import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../../shared/concurrency/abort-signal-reason'
import { claudeModelAllowsUltracode } from './claude-structured-session-options'
import { keptCliRefusedFlagSettings } from '../../relay/claude-kept-permission'
import type { ClaudeSession } from '../claude-structured-session-state'
import {
  claudeAppliedEffort,
  claudeTakesFlagSettings,
  setClaudeStructuredOption
} from './claude-structured-options'

export async function applyClaudeMessageFlags(
  session: ClaudeSession,
  options: AgentSessionExecutionOptions,
  timeoutMs: number | undefined,
  signal?: AbortSignal
): Promise<void> {
  const ultracode = claudeModelAllowsUltracode(session)
    ? (options.ultracode ?? session.options.get('ultracode'))
    : undefined
  const { effort, fastMode } = options
  if (ultracode === undefined && effort === undefined && fastMode === undefined) {
    return
  }
  if (!(await claudeTakesFlagSettings(session))) {
    return
  }
  // Effort writes must carry the switch's new value, including an explicit off.
  throwIfSignalAborted(signal)
  if (ultracode !== undefined && session.appliedInputOptions.get('ultracode') !== ultracode) {
    await writeClaudeFlagSetting(session, { key: 'ultracode', value: ultracode }, timeoutMs, signal)
  }
  throwIfSignalAborted(signal)
  if (effort && !claudeAppliedEffort(session, effort)) {
    await writeClaudeFlagSetting(session, { key: 'effort', value: effort }, timeoutMs, signal)
  }
  throwIfSignalAborted(signal)
  if (fastMode !== undefined && session.appliedInputOptions.get('fastMode') !== fastMode) {
    await writeClaudeFlagSetting(session, { key: 'fastMode', value: fastMode }, timeoutMs, signal)
  }
}

/** A kept CLI that refuses flag settings runs this message on the choices it already has. */
function writeClaudeFlagSetting(
  session: ClaudeSession,
  input: { key: string; value: string },
  timeoutMs: number | undefined,
  signal: AbortSignal | undefined
): Promise<unknown> {
  return waitForPromiseWithSignal(
    setClaudeStructuredOption(session, input, timeoutMs).catch((error: unknown) =>
      keptCliRefusedFlagSettings(session, error)
    ),
    signal
  )
}
