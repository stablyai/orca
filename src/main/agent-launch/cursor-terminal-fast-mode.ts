import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { SessionOptionValue } from '../../shared/native-chat/input/native-chat-session-options'
import { composeAgentLaunchModel } from '../../shared/agent-session/options/launch/agent-session-option-launch'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

export class CursorTerminalFastModeUnavailableError extends OrchestrationError {
  constructor(requestedFastMode: 'on' | 'off') {
    super(
      'capability_unsupported',
      `Cursor terminal launch could not apply --fast-mode ${requestedFastMode}. Specify a compatible Cursor model with --model or configure one on the Orca host.`
    )
  }
}

export function assertCursorTerminalFastModeApplied(
  agent: TuiAgent,
  launchSource: string | undefined,
  requestedFastMode: SessionOptionValue | undefined,
  appliedOptions: Readonly<Record<string, SessionOptionValue>> | undefined
): void {
  if (
    agent === 'cursor' &&
    launchSource === 'cli' &&
    (requestedFastMode === 'true' ||
      requestedFastMode === true ||
      requestedFastMode === 'false' ||
      requestedFastMode === false) &&
    Boolean(composeAgentLaunchModel(agent, appliedOptions ?? {})?.endsWith('-fast')) !==
      (requestedFastMode === 'true' || requestedFastMode === true)
  ) {
    throw new CursorTerminalFastModeUnavailableError(
      requestedFastMode === 'true' || requestedFastMode === true ? 'on' : 'off'
    )
  }
}
