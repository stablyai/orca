import * as z from 'zod'
import { LOCAL_TASK_STATUSES } from '#shared/work-items/local-task'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const ProjectId = z.string().min(1)
const TaskId = z.number().int().positive()

const ListArgs = z.object({ projectId: ProjectId })
const CreateArgs = z.object({
  projectId: ProjectId,
  title: z.string(),
  description: z.string().optional()
})
const UpdateArgs = z.object({
  projectId: ProjectId,
  id: TaskId,
  title: z.string().optional(),
  description: z.string().optional(),
  status: z.enum(LOCAL_TASK_STATUSES).optional()
})
const DeleteArgs = z.object({ projectId: ProjectId, id: TaskId })

export function registerLocalTaskHandlers(store: Store, ipc: IpcHandleRegistrar): void {
  const { localTasks } = store.parts
  ipc.handle('localTasks:list', (_event, args: unknown) =>
    localTasks.listLocalTasks(ListArgs.parse(args).projectId)
  )
  ipc.handle('localTasks:create', (_event, args: unknown) => {
    const { projectId, ...input } = CreateArgs.parse(args)
    return localTasks.createLocalTask(projectId, input)
  })
  ipc.handle('localTasks:update', (_event, args: unknown) => {
    const { projectId, id, ...patch } = UpdateArgs.parse(args)
    return localTasks.updateLocalTask(projectId, id, patch)
  })
  ipc.handle('localTasks:delete', (_event, args: unknown) => {
    const { projectId, id } = DeleteArgs.parse(args)
    return localTasks.deleteLocalTask(projectId, id)
  })
}
