import type { ComputerAppQuery } from '../../shared/computer/computer-use-runtime-types'
import type { RuntimeClient } from '../runtime/client'
import { RuntimeClientError } from '../runtime/connection/types'
import { getOptionalStringFlag, getRequiredStringFlag } from '../arguments/flags'
import { getBrowserWorktreeSelector } from '../workspace-selection/workspace-selector'
import { readInjectedAgentSessionId } from '../../shared/agent-session/lifecycle/launch/agent-session-caller-env'

export type ComputerCliTarget = {
  session?: string
  worktree?: string
  app: ComputerAppQuery
  callerSessionId?: string
}

export async function getComputerCommandTarget(
  flags: Map<string, string | boolean>,
  cwd: string,
  client: RuntimeClient
): Promise<ComputerCliTarget> {
  const app = getRequiredStringFlag(flags, 'app')
  const session = getOptionalStringFlag(flags, 'session')
  const worktree = getOptionalStringFlag(flags, 'worktree')
  if (session && worktree) {
    throw new RuntimeClientError(
      'invalid_argument',
      'Computer-use targeting accepts either --session or --worktree, not both'
    )
  }
  const caller = computerCallerChat(client)
  if (session) {
    return { session, app, ...caller }
  }
  return {
    app,
    worktree: await getBrowserWorktreeSelector(flags, cwd, client),
    ...caller
  }
}

/** Names the chat running this command so its live preview follows the window; a session id names a chat only on its own host. */
function computerCallerChat(client: RuntimeClient): { callerSessionId?: string } {
  const sessionId = readInjectedAgentSessionId()
  return sessionId && !client.isRemote ? { callerSessionId: sessionId } : {}
}
