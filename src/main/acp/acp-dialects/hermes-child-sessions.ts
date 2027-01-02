// Local Hermes state.db subagent observations.

import type { AcpDialectNotification } from './acp-dialect'
import { observedChildUpdate } from './observed-child-sessions'

export const HERMES_CHILD_UPDATE_METHOD = 'hermes/session/child_update'

export function hermesChildUpdate(
  method: string,
  params: unknown
): AcpDialectNotification | undefined {
  return method === HERMES_CHILD_UPDATE_METHOD ? observedChildUpdate(params) : undefined
}
