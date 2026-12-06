import type { TuiAgent } from '../../shared/agent-launch/catalog/tui-agent'
import type { SessionOptionValue } from '../../shared/native-chat/input/native-chat-session-options'
import { composeAgentLaunchModel } from '../../shared/agent-session/options/launch/agent-session-option-launch'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

export class CursorTerminalFastModeUnavailableError extends OrchestrationError {
  constructor() {
    super(
      'capability_unsupported',
      'Cursor terminal launch could not apply --fast-mode on. Specify a fast-capable Cursor model with --model or configure one on the Orca host.'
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
    (requestedFastMode === 'true' || requestedFastMode === true) &&
    !composeAgentLaunchModel(agent, appliedOptions ?? {})?.endsWith('-fast')
  ) {
    throw new CursorTerminalFastModeUnavailableError()
  }
}
