import type { LocalTask, LocalTaskCreateInput, LocalTaskPatch } from '#shared/work-items/local-task'

export type LocalTaskApi = {
  list: (args: { projectId: string }) => Promise<LocalTask[]>
  create: (args: { projectId: string } & LocalTaskCreateInput) => Promise<LocalTask>
  /** Null when the task no longer exists. */
  update: (args: { projectId: string; id: number } & LocalTaskPatch) => Promise<LocalTask | null>
  delete: (args: { projectId: string; id: number }) => Promise<boolean>
}
