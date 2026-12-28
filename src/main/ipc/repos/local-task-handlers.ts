import * as z from 'zod'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { LOCAL_TASK_STATUSES } from '#shared/work-items/local-task'
import type { Store } from '../../persistence/loading-store/store'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'

const ListArgs = lazyZodSchema(() => z.object({ projectId: z.string().min(1) }))
const CreateArgs = lazyZodSchema(() =>
  z.object({
    projectId: z.string().min(1),
    title: z.string(),
    description: z.string().optional()
  })
)
const UpdateArgs = lazyZodSchema(() =>
  z.object({
    projectId: z.string().min(1),
    id: z.number().int().positive(),
    title: z.string().optional(),
    description: z.string().optional(),
    status: z.enum(LOCAL_TASK_STATUSES).optional()
  })
)
const DeleteArgs = lazyZodSchema(() =>
  z.object({ projectId: z.string().min(1), id: z.number().int().positive() })
)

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
