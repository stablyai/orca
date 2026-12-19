import type { HostAdapter, HostAgent } from '../bridge/host-contract'
import type { CompactTarget } from './session-context'
import { parseWorkerName } from './worker-list'

export type WorkerAction = 'pause' | 'resume' | 'stop'
export type WorkerTarget = CompactTarget

export const RESUME_PROMPT = 'Continue where you left off.'

export function workerTarget(agent: HostAgent): WorkerTarget {
  return { paneId: agent.paneId, name: agent.name ?? '', session: agent.session?.value ?? null }
}

/** Why the live agents no longer allow this action; null when they do. */
export function workerActionError(
  agents: readonly HostAgent[],
  action: WorkerAction,
  target: WorkerTarget
): string | null {
  const agent = agents.find((candidate) => candidate.paneId === target.paneId)
  // Pane ids get reused, and only worker panes may be acted on.
  if (
    !agent?.name ||
    !parseWorkerName(agent.name) ||
    agent.name !== target.name ||
    (agent.session?.value ?? null) !== target.session
  ) {
    return 'That worker is no longer in this pane'
  }
  if (action === 'pause') {
    // Esc in a blocked session would answer its prompt.
    return agent.status === 'working' ? null : 'Only a running worker can be paused'
  }
  if (action === 'resume') {
    return agent.status === 'idle' || agent.status === 'done'
      ? null
      : 'Only an idle worker can be resumed'
  }
  return action === 'stop' ? null : 'Unknown action'
}

/** Checks the live agents again, then acts; returns why nothing was done, or null. */
export async function runWorkerAction(
  host: Pick<HostAdapter, 'agents' | 'interrupt' | 'tell' | 'close'>,
  action: WorkerAction,
  target: WorkerTarget
): Promise<string | null> {
  const refused = workerActionError(await host.agents(), action, target)
  if (refused) {
    return refused
  }
  if (action === 'pause') {
    await host.interrupt(target.paneId)
  } else if (action === 'resume') {
    await host.tell(target.paneId, RESUME_PROMPT)
  } else {
    await host.close(target.paneId)
  }
  return null
}
