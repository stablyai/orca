import type { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import type {
  WorktreeLineageCandidate,
  ResolvedWorkspaceParent,
  WorktreeLineageInput,
  WorktreeLineageResolution
} from './runtime-worktree-lineage-resolution'

type Lineage = Extract<WorktreeLineageResolution, { kind: 'lineage' }>

/** A worker's create names its parent outright; its Task makes the link the worker's, which is how a bot's workspaces are told apart. */
export function workerCreatedLineage(input: WorktreeLineageInput, explicit: Lineage): Lineage {
  const context = input.orchestrationContext
  if (!context?.taskId) {
    return explicit
  }
  return {
    kind: 'lineage',
    parent: explicit.parent,
    origin: 'orchestration',
    capture:
      explicit.capture.source === 'active-workspace'
        ? explicit.capture
        : { source: 'orchestration-context', confidence: 'explicit' },
    taskId: context.taskId,
    ...(context.orchestrationRunId ? { orchestrationRunId: context.orchestrationRunId } : {}),
    ...(context.coordinatorHandle ? { coordinatorHandle: context.coordinatorHandle } : {}),
    ...(input.callerTerminalHandle ? { createdByTerminalHandle: input.callerTerminalHandle } : {})
  }
}

export async function resolveWorkerTaskCandidate(
  taskId: string,
  deps: {
    getDb(): OrchestrationDb | null
    showTerminal(handle: string): Promise<{ worktreeId: string }>
  },
  resolveParent: (selector: string) => Promise<ResolvedWorkspaceParent>
): Promise<WorktreeLineageCandidate | null> {
  const db = deps.getDb()
  const dispatch = db?.dispatches.getDispatchContext(taskId)
  const handle = dispatch?.assignee_handle ?? db?.tasks.getTask(taskId)?.created_by_terminal_handle
  if (!handle) {
    return null
  }
  try {
    const terminal = await deps.showTerminal(handle)
    return {
      source: 'orchestration-context',
      // As for the caller's own terminal: a task made in a folder workspace names that folder.
      parent: await resolveParent(`id:${terminal.worktreeId}`),
      taskId
    }
  } catch {
    return null
  }
}
