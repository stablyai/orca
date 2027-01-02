import type { OrcaRuntimeService } from '../../../orca-runtime'
import { isPlainRecord } from '#shared/validation/plain-record'
import { podHostStillIdle } from './pool-pod-closing'

type FreeRuntime = {
  parts: {
    orchestration: Pick<
      OrcaRuntimeService['parts']['orchestration'],
      'callOrchestrationWorkerServer'
    >
  }
}

const CALL_TIMEOUT_MS = 60_000

function worktreesOf(answer: unknown): { id: string; main: boolean }[] {
  const list = isPlainRecord(answer) ? answer.worktrees : undefined
  if (!Array.isArray(list)) {
    return []
  }
  return list.flatMap((w: unknown) => {
    return isPlainRecord(w) && typeof w.id === 'string'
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
  const listed = await runtime.parts.orchestration.callOrchestrationWorkerServer(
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
    await runtime.parts.orchestration.callOrchestrationWorkerServer(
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

/** Used pods the plan keeps warm: their worker's workspaces are removed first (once, in the background). */
export async function freePlannedPods(
  runtime: FreeRuntime & {
    parts: {
      orchestration: Pick<OrcaRuntimeService['parts']['orchestration'], 'getOrchestrationDb'>
    }
  },
  freeing: Set<string>,
  names: readonly string[],
  envByName: Map<string, string>
): Promise<string[]> {
  const done: string[] = []
  for (const name of names) {
    const environmentId = envByName.get(name)
    if (!environmentId || freeing.has(name)) {
      continue
    }
    freeing.add(name)
    try {
      const db = runtime.parts.orchestration.getOrchestrationDb()
      if (
        await freePoolPodWorkspaces(runtime, environmentId, () =>
          podHostStillIdle(db, environmentId)
        )
      ) {
        done.push(name)
      }
    } catch (error) {
      console.warn(
        `[pool-manager] could not clean pod ${name}:`,
        error instanceof Error ? error.message : error
      )
    } finally {
      freeing.delete(name)
    }
  }
  return done
}
