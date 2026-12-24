import { record, terminalClaudeTaskRunState } from './claude-background-task-frames'
import type { TrackedClaudeBackgroundTask } from './claude-settled-background-tasks'

/** Live background commands their workflow's row stands for, kept to show if they outlive it. */
export class ClaudeWorkflowHiddenTasks {
  private tasks = new Map<string, TrackedClaudeBackgroundTask>()

  constructor(private readonly isWorkflowMember: (id: string) => boolean) {}

  /** `shown`: the task's entry from before it was known to be a workflow's. */
  observe(
    id: string,
    message: Record<string, unknown>,
    shown: TrackedClaudeBackgroundTask | undefined
  ): void {
    const ended =
      message.subtype === 'task_notification' ||
      (message.subtype === 'task_updated' &&
        terminalClaudeTaskRunState(record(message.patch)?.status) !== null)
    if (ended) {
      this.tasks.delete(id)
    } else if (shown?.backgrounded) {
      this.tasks.set(id, shown)
    }
  }

  set(id: string, task: TrackedClaudeBackgroundTask): void {
    this.tasks.set(id, task)
  }

  takeAll(): ReadonlyMap<string, TrackedClaudeBackgroundTask> {
    const all = this.tasks
    this.tasks = new Map()
    return all
  }

  takeOutlived(): [string, TrackedClaudeBackgroundTask][] {
    const outlived = [...this.tasks].filter(([id]) => !this.isWorkflowMember(id))
    for (const [id] of outlived) {
      this.tasks.delete(id)
    }
    return outlived
  }

  clear(): void {
    this.tasks.clear()
  }
}
