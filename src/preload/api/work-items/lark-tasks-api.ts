import type { LarkResult, LarkTaskData, LarkTaskRequest } from '#shared/work-items/lark-tasks'

export type LarkTasksApi = {
  request: <T extends LarkTaskRequest>(request: T) => Promise<LarkResult<LarkTaskData[T['op']]>>
}
