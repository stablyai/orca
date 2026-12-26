import type { WslTranscriptFsTaskPriority } from './wsl-transcript-fs-gate'

export function createWslTranscriptFsQueue<
  T extends { route: string; priority: WslTranscriptFsTaskPriority }
>(maxExact: number, maxScansPerRoute: number) {
  const queuedTasks: T[] = []
  let queuedExactCount = 0
  const queuedScansByRoute = new Map<string, number>()

  function hasQueueRoom(route: string, priority: WslTranscriptFsTaskPriority): boolean {
    return priority === 'exact'
      ? queuedExactCount < maxExact
      : (queuedScansByRoute.get(route) ?? 0) < maxScansPerRoute
  }

  function enqueue(task: T): void {
    queuedTasks.push(task)
    if (task.priority === 'exact') {
      queuedExactCount++
    } else {
      queuedScansByRoute.set(task.route, (queuedScansByRoute.get(task.route) ?? 0) + 1)
    }
  }

  function dequeueAt(index: number): T | undefined {
    const [task] = queuedTasks.splice(index, 1)
    if (task?.priority === 'exact') {
      queuedExactCount--
    } else if (task) {
      const count = queuedScansByRoute.get(task.route) ?? 0
      if (count <= 1) {
        queuedScansByRoute.delete(task.route)
      } else {
        queuedScansByRoute.set(task.route, count - 1)
      }
    }
    return task
  }

  const tasks: readonly T[] = queuedTasks
  return { tasks, hasQueueRoom, enqueue, dequeueAt }
}
