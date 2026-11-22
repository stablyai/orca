// A swarm board's tasks as steps: each task sits one step after the latest task it waits on, so
// tasks in one step can run side by side. Shape only; every state shown is the server's.
import type { RunBoard } from '../../../../shared/cloud-bots/cloud-bots-board-wire'

export type BoardTask = RunBoard['tasks'][number]

export type SwarmLineage =
  | { kind: 'base' }
  | { kind: 'task'; taskKey: string; title: string; sha: string | null }

/** Tasks grouped by dependency depth, in the server's order within a step. */
export function swarmSteps(tasks: readonly BoardTask[]): BoardTask[][] {
  const byKey = new Map(tasks.map((task) => [task.taskKey, task]))
  const depth = new Map<string, number>()
  const visiting = new Set<string>()
  const depthOf = (task: BoardTask): number => {
    const known = depth.get(task.taskKey)
    if (known !== undefined) {
      return known
    }
    // A cycle or an unknown dependency can't come from a valid plan; it must not hang the board.
    if (visiting.has(task.taskKey)) {
      return 0
    }
    visiting.add(task.taskKey)
    let level = 0
    for (const key of task.dependsOn) {
      const parent = byKey.get(key)
      if (parent && parent.taskKey !== task.taskKey) {
        level = Math.max(level, depthOf(parent) + 1)
      }
    }
    visiting.delete(task.taskKey)
    depth.set(task.taskKey, level)
    return level
  }
  const steps: BoardTask[][] = []
  for (const task of tasks) {
    const level = depthOf(task)
    ;(steps[level] ??= []).push(task)
  }
  return steps.filter((step) => step !== undefined)
}

/** Where a task's workspace starts: the pinned base, or a predecessor's accepted commit. */
export function swarmLineage(task: BoardTask, tasks: readonly BoardTask[]): SwarmLineage {
  if (task.startFrom === 'base') {
    return { kind: 'base' }
  }
  const from = task.startFrom.task
  const parent = tasks.find((entry) => entry.taskKey === from)
  return {
    kind: 'task',
    taskKey: from,
    title: parent?.title ?? from,
    sha: parent?.acceptedCommitSha ?? null
  }
}

/** A board worth drawing: more than one task, or any task that waits on another. */
export function isSwarmBoard(board: {
  tasks: readonly { dependsOn: readonly string[] }[]
}): boolean {
  return board.tasks.length > 1 || board.tasks.some((task) => task.dependsOn.length > 0)
}
