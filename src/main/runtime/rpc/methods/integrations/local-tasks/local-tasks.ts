import { defineMethod } from '../../../core'
import {
  claimLocalTask,
  closeLocalTask,
  releaseLocalTask
} from '../../../../../../shared/local-tasks/local-task'
import {
  LocalTaskClaim,
  LocalTaskClose,
  LocalTaskCreate,
  LocalTaskGet,
  LocalTaskRelease
} from '../../../../../../shared/rpc-contract/local-tasks/local-tasks-params'
import {
  changeLocalTask,
  createLocalTask,
  getLocalTask,
  listLocalTasks
} from '../../../../../local-tasks/local-task-store'

// Why: tasks live on the host running this runtime; paired and SSH clients write there, never locally.
const local = { permission: 'workspace', share: 'not-shared' } as const

export const LOCAL_TASK_METHODS = [
  defineMethod({
    name: 'localTasks.list',
    ...local,
    params: null,
    handler: async () => ({ tasks: await listLocalTasks() })
  }),
  defineMethod({
    name: 'localTasks.get',
    ...local,
    params: LocalTaskGet,
    handler: (params) => getLocalTask(params.id)
  }),
  defineMethod({
    name: 'localTasks.create',
    ...local,
    params: LocalTaskCreate,
    handler: (params) => createLocalTask(params)
  }),
  defineMethod({
    name: 'localTasks.claim',
    ...local,
    params: LocalTaskClaim,
    handler: (params) => changeLocalTask(params.id, (task) => claimLocalTask(task, params.as))
  }),
  defineMethod({
    name: 'localTasks.release',
    ...local,
    params: LocalTaskRelease,
    handler: (params) =>
      changeLocalTask(params.id, (task) => releaseLocalTask(task, params.as, params.force === true))
  }),
  defineMethod({
    name: 'localTasks.close',
    ...local,
    params: LocalTaskClose,
    handler: (params) =>
      changeLocalTask(params.id, (task) => closeLocalTask(task, params.status, params.reason))
  })
]
