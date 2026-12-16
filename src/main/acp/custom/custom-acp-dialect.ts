// A custom agent is any local command, so it gets only extensions that act on what the agent
// itself sends or announces; other agents never send these and keep generic behavior.

import type { AcpDialect } from '../acp-dialects/acp-dialect'
import {
  evotBackgroundTaskNotification,
  evotBackgroundTaskStop
} from '../acp-dialects/evot-background-tasks'

export const CUSTOM_ACP_DIALECT: AcpDialect = {
  notification: (method, params) => evotBackgroundTaskNotification(method, params),
  backgroundTaskStop: evotBackgroundTaskStop
}
