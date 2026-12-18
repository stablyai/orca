import {
  TaskGroupCreate,
  TaskGroupDelete,
  TaskGroupExport,
  TaskGroupRead,
  TaskGroupSend
} from '../../../../shared/bots/task-group-api'
import {
  TaskGroupApiError,
  createIdempotentTaskGroup,
  listTaskGroups,
  readTaskGroup,
  sendTaskGroupMessage
} from '../../../bots/task-group-api'
import { deleteArchivedTaskGroup, exportTaskGroupSnapshot } from '../../../bots/task-group-archive'
import { runtimeBotGroups } from '../../../bots/bot-group-runtime'
import { InvalidArgumentError, defineMethod, type RpcContext } from '../core'

/** The task-group facade is local-only: the owner's desktop or this host's `orca` CLI.
 *  Paired phones/remote desktops, plugins and shared teammates do not get room administration. */
function assertTaskGroupCaller(context: Pick<RpcContext, 'caller'>): void {
  const kind = context.caller?.kind
  if (kind === 'local-cli' || kind === 'desktop') {
    return
  }
  throw new InvalidArgumentError(
    'Task groups can be managed only from this computer’s Orca desktop or `orca` CLI.'
  )
}

function asInvalidArgument(error: unknown): never {
  if (error instanceof TaskGroupApiError) {
    throw new InvalidArgumentError(error.message)
  }
  throw error
}

/** Minimal formal task-group API (ADR-0001). It wraps the owner-only bots.groups.* backend
 *  without exposing update/reorder/stop/thread administration, remote rosters, or owner rooms. */
export const TASK_GROUP_METHODS = [
  defineMethod({
    name: 'bots.taskGroups.create',
    permission: 'workspace',
    share: 'not-shared',
    params: TaskGroupCreate,
    handler: async (params, context) => {
      assertTaskGroupCaller(context)
      context.runtime.bots.assertEnabled()
      try {
        return await createIdempotentTaskGroup(runtimeBotGroups(context.runtime), params)
      } catch (error) {
        return asInvalidArgument(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.taskGroups.list',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: (_params, context) => {
      assertTaskGroupCaller(context)
      context.runtime.bots.assertEnabled()
      return { groups: listTaskGroups(runtimeBotGroups(context.runtime)) }
    }
  }),
  defineMethod({
    name: 'bots.taskGroups.read',
    permission: 'workspace',
    share: 'not-shared',
    params: TaskGroupRead,
    handler: (params, context) => {
      assertTaskGroupCaller(context)
      context.runtime.bots.assertEnabled()
      try {
        return readTaskGroup(runtimeBotGroups(context.runtime), params)
      } catch (error) {
        return asInvalidArgument(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.taskGroups.send',
    permission: 'workspace',
    share: 'not-shared',
    params: TaskGroupSend,
    handler: async (params, context) => {
      assertTaskGroupCaller(context)
      context.runtime.bots.assertEnabled()
      try {
        const message = await sendTaskGroupMessage(runtimeBotGroups(context.runtime), params)
        return { message }
      } catch (error) {
        return asInvalidArgument(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.taskGroups.export',
    permission: 'workspace',
    share: 'not-shared',
    params: TaskGroupExport,
    handler: (params, context) => {
      assertTaskGroupCaller(context)
      context.runtime.bots.assertEnabled()
      try {
        return exportTaskGroupSnapshot(runtimeBotGroups(context.runtime), params)
      } catch (error) {
        return asInvalidArgument(error)
      }
    }
  }),
  defineMethod({
    name: 'bots.taskGroups.delete',
    permission: 'workspace',
    share: 'not-shared',
    params: TaskGroupDelete,
    handler: async (params, context) => {
      assertTaskGroupCaller(context)
      context.runtime.bots.assertEnabled()
      try {
        return await deleteArchivedTaskGroup(runtimeBotGroups(context.runtime), params)
      } catch (error) {
        return asInvalidArgument(error)
      }
    }
  })
]
