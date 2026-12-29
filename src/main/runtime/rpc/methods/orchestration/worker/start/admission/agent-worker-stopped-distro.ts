import type { OrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { sessionCallerOf } from '../../../../../../orchestration/addressing/orchestration-caller-identity'
import { isAgentTerminal } from '../../../../../callers/agent-command'
import {
  creationPlaces,
  refuseStartInStoppedDistro,
  workspacePlaces
} from '../../../../workspaces/agent-start-stopped-distro'
import { refuseChatInStoppedDistro } from '../../../chat-assignee-admission'
import type { LocalWorkerStartRequest } from '../worker-start-input'

type WorkerCaller = Pick<
  LocalWorkerStartRequest,
  'runtime' | 'callerSession' | 'helperCreator' | 'coordinator'
>

type WorkerPlacement = {
  existingWorktree: string
  /** Set when the start creates its worktree. */
  creationRepo?: () => Promise<string>
}

/** Before anything is created or probed: an agent's worker must not boot a stopped distro. */
export async function refuseAgentWorkerInStoppedDistro(
  caller: WorkerCaller,
  { chat, creationRepo, existingWorktree }: WorkerPlacement & { chat: OrcaSessionId | null }
): Promise<void> {
  if (process.platform !== 'win32' || !(await isKnownAgent(caller))) {
    return
  }
  if (chat) {
    return refuseChatInStoppedDistro(chat)
  }
  const { runtime } = caller
  await refuseStartInStoppedDistro('This worker would run in', async () =>
    creationRepo
      ? creationPlaces(runtime, await creationRepo())
      : workspacePlaces(runtime, existingWorktree)
  )
}

async function isKnownAgent(caller: WorkerCaller): Promise<boolean> {
  return (
    !!sessionCallerOf(caller.callerSession) ||
    !!caller.helperCreator ||
    isAgentTerminal(caller.runtime, caller.coordinator ?? {})
  )
}
