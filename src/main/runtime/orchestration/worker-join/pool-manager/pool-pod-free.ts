import type { OrcaRuntimeService } from '../../../orca-runtime'
import { isRecord } from '../../../../../shared/agent-status/child-work/agent-status-child-work-value-guards'

type FreeRuntime = Pick<OrcaRuntimeService, 'callOrchestrationWorkerServer'>

const CALL_TIMEOUT_MS = 60_000

function worktreesOf(answer: unknown): { id: string; main: boolean }[] {
  const list = isRecord(answer) ? answer.worktrees : undefined
  if (!Array.isArray(list)) {
    return []
  }
  return list.flatMap((w: unknown) => {
    return isRecord(w) && typeof w.id === 'string'
      ? [{ id: w.id, main: w.isMainWorktree === true }]
      : []
  })
}

/**
 * A pod whose worker ended goes back to the warm pool like a VM would: the worker's workspaces are
 * removed (their processes stop with them); the project checkouts stay as a warm cache. False:
 * work reached the pod meanwhile, so it stays used.
 */
export async function freePoolPodWorkspaces(
  runtime: FreeRuntime,
  environmentId: string,
  stillIdle: () => boolean
): Promise<boolean> {
  const listed = await runtime.callOrchestrationWorkerServer(
    environmentId,
    'worktree.list',
    { limit: 1000 },
    CALL_TIMEOUT_MS
  )
  for (const worktree of worktreesOf(listed).filter((w) => !w.main)) {
    // A start that reached the pod anyway keeps it: nothing of its workspace is removed.
    if (!stillIdle()) {
      return false
    }
    await runtime.callOrchestrationWorkerServer(
      environmentId,
      'worktree.rm',
      {
        worktree: `id:${worktree.id}`,
        hostId: 'local',
        force: true,
        waitForBackgroundRemoval: true
      },
      CALL_TIMEOUT_MS
    )
  }
  return true
}
