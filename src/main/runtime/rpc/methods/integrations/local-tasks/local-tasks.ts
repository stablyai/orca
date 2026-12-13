import { defineMethod, notShared } from '../../../core'
import { listLocalTasks } from '../../../../../local-tasks/local-task-store'
import {
  claimLocalTask,
  createLocalTask,
  releaseLocalTask,
  renewLocalTask,
  updateLocalTask
} from '../../../../../local-tasks/local-task-writes'
import {
  ClaimLocalTask,
  CreateLocalTask,
  ReleaseLocalTask,
  RenewLocalTask,
  UpdateLocalTask
} from '../../../../../../shared/rpc-contract/local-tasks/local-tasks-params'

// Why: tasks live on the host that runs this runtime, so remote hosts and mobile read them over RPC;
// the renderer never touches the folder directly.
export const LOCAL_TASK_METHODS = [
  defineMethod({
    name: 'localTasks.list',
    ...notShared('workspace'),
    params: null,
    handler: async () => listLocalTasks()
  }),
  defineMethod({
    name: 'localTasks.create',
    ...notShared('workspace'),
    params: CreateLocalTask,
    handler: async (params) => createLocalTask(params)
  }),
  defineMethod({
    name: 'localTasks.update',
    ...notShared('workspace'),
    params: UpdateLocalTask,
    handler: async (params) => updateLocalTask(params.id, params.patch)
  }),
  defineMethod({
    name: 'localTasks.claim',
    ...notShared('workspace'),
    params: ClaimLocalTask,
    handler: async (params) => claimLocalTask(params.id, params.claimer)
  }),
  defineMethod({
    name: 'localTasks.release',
    ...notShared('workspace'),
    params: ReleaseLocalTask,
    handler: async (params) => releaseLocalTask(params.id, params.claimer)
  }),
  defineMethod({
    name: 'localTasks.renew',
    ...notShared('workspace'),
    params: RenewLocalTask,
    handler: async (params) => renewLocalTask(params.id, params.claimer)
  })
]
