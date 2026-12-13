import { AGENT_SESSION_GOAL_CONTROL_COPY } from '../../../shared/agent-session/view/agent-session-goal-control-copy'
import type { StructuredAgentSessionAdapter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import type { AcpOptionWriteBound } from '../options/acp-session-option-write'
import { acpControlsSettled } from '../options/acp-session-option-write'
import { flushDeferredAcpPermissionMode } from '../options/acp-deferred-permission-mode'
import { applyAcpMessageOptions } from '../turns/acp-message-execution-options'
import { AcpAgentError } from '../transport/acp-errors'
import type { AcpStructuredSession } from './acp-structured-session-contract'

type ChangeGoal = NonNullable<StructuredAgentSessionAdapter['changeThreadGoal']>

export async function changeAcpThreadGoal(
  session: AcpStructuredSession,
  input: Parameters<ChangeGoal>[0],
  bound: AcpOptionWriteBound,
  setOption: (key: string, value: string) => Promise<unknown>,
  current: () => boolean
): ReturnType<ChangeGoal> {
  const control = session.spec.dialect.threadGoalControl
  if (!control || !control.supported(await session.connection.initialize())) {
    return { ok: false, rejected: 'This agent does not offer goal controls.' }
  }
  const assertCurrent = () => {
    input.signal?.throwIfAborted()
    if (!current() || session.fence !== input.fence || session.closeRequested) {
      throw new Error('Goal acquisition ended')
    }
  }
  const startsWork =
    input.change.kind === 'set' ||
    (input.change.kind === 'status' && input.change.status === 'active')
  if (startsWork) {
    try {
      assertCurrent()
      await acpControlsSettled(session, input.signal)
      if (
        !(await applyAcpMessageOptions(
          session,
          input.executionOptions,
          setOption,
          current,
          input.signal
        ))
      ) {
        return { ok: false, rejected: AGENT_SESSION_GOAL_CONTROL_COPY.settingsUnconfirmed }
      }
      await flushDeferredAcpPermissionMode(session, bound)
      assertCurrent()
    } catch {
      return { ok: false, rejected: AGENT_SESSION_GOAL_CONTROL_COPY.settingsUnconfirmed }
    }
  }
  for (const request of control.requests(input.change, input.replacesGoal)) {
    assertCurrent()
    try {
      await session.connection.requestExtension(
        request.method,
        { ...request.params, sessionId: session.lane.translator.providerSessionId },
        bound.timeoutMs
      )
    } catch (error) {
      if (error instanceof AcpAgentError) {
        return { ok: false, rejected: error.message }
      }
      throw error
    }
  }
  return { ok: true }
}
