// The end of a background command's log. The path comes from the session's own journal, never from
// the caller, so a chat reads only its own tasks' logs.

import { BackgroundTaskOutputParams } from '#shared/rpc-contract/structured-agent-session/structured-agent-session-params'
import {
  AGENT_SESSION_BACKGROUND_TASK_OUTPUT_METHOD,
  type AgentSessionBackgroundTaskOutput
} from '#shared/agent-session/background-tasks/background-task-output-file'
import { defineMethod } from '../../../core'
import { requireInstalledStructuredHost } from '../creation/structured-agent-session-gate'
import { backgroundTaskOutputPath } from './background-task-output-path'
import { readBackgroundTaskOutput } from './background-task-output-read'

export const STRUCTURED_AGENT_SESSION_BACKGROUND_TASK_OUTPUT_METHODS = [
  defineMethod({
    name: AGENT_SESSION_BACKGROUND_TASK_OUTPUT_METHOD,
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: { class: 'scoped', hostWindow: 'none', member: false } },
    params: BackgroundTaskOutputParams,
    handler: async (params, ctx): Promise<AgentSessionBackgroundTaskOutput> => {
      const host = await requireInstalledStructuredHost(ctx, params.sessionId)
      if (host.deps.store.getConversation(params.sessionId)?.provider !== 'claude') {
        return { status: 'missing' }
      }
      const path = await backgroundTaskOutputPath(host, params.sessionId, params.taskId)
      return path === null
        ? { status: 'missing' }
        : readBackgroundTaskOutput(path, params.taskId, params.revision)
    }
  })
]
