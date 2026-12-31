import type { AcpDialect } from './acp-dialect'
import {
  ARKLOOP_BACKGROUND_TASK_CAPABILITY,
  arkLoopBackgroundTaskNotification,
  arkLoopBackgroundTaskStop
} from './arkloop-background-tasks'
import {
  ARKLOOP_CHILD_SESSION_CAPABILITY,
  arkLoopChildToolAgentId,
  arkLoopNotification,
  arkLoopSpawnCall
} from './arkloop-child-sessions'
import { arkLoopDiffRepeatsCall, arkLoopFileToolName } from './arkloop-file-edits'

export const ARKLOOP_ACP_DIALECT: AcpDialect = {
  clientCapabilities: {
    _meta: {
      [ARKLOOP_CHILD_SESSION_CAPABILITY]: true,
      [ARKLOOP_BACKGROUND_TASK_CAPABILITY]: true
    }
  },
  childSessionStop: {
    supported: (initialized) => initialized.agentCapabilities?.sessionCapabilities?.close != null
  },
  backgroundTaskStop: arkLoopBackgroundTaskStop,
  diffRepeatsCall: arkLoopDiffRepeatsCall,
  // Maps Orca's Build/Plan toggle when `arkloop acp` advertises a `mode` config selector.
  interactionModes: { default: 'default', plan: 'plan' },
  normalizeToolUpdate: arkLoopSpawnCall,
  notification: (method, params) =>
    arkLoopBackgroundTaskNotification(method, params) ?? arkLoopNotification(method, params),
  // Each model advertises its own effort levels while selected.
  probesModelEfforts: 'eager',
  toolCallAgentId: arkLoopChildToolAgentId,
  toolName: arkLoopFileToolName,
  // A subagent's result or a finished background command wakes the main agent in its own turn.
  wakesOnBackgroundExit: true
}
