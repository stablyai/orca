import {
  ThreadsChangeParams,
  ThreadsListParams,
  ThreadsSyncParams
} from '#shared/rpc-contract/threads/threads-params'
import { defineMethod, InvalidArgumentError } from '../../core'
import { isPersonCaller } from '../orchestration/access/worker-approval-access'

export const THREAD_METHODS = [
  defineMethod({
    name: 'threads.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ThreadsListParams,
    handler: (params, { runtime }) => runtime.parts.threads.listClosed(params.revision)
  }),
  defineMethod({
    name: 'threads.change',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ThreadsChangeParams,
    handler: (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError('Only a person can change threads.')
      }
      return context.runtime.parts.threads.change(params)
    }
  }),
  defineMethod({
    name: 'threads.sync',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: ThreadsSyncParams,
    handler: (params, context) => {
      if (context.plugin || !isPersonCaller(context)) {
        throw new InvalidArgumentError("Only a person's own computer can share threads.")
      }
      return context.runtime.parts.threads.sync(params)
    }
  })
]
