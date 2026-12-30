import { ThreadsListParams } from '#shared/rpc-contract/threads/threads-params'
import { defineMethod } from '../../core'

export const THREAD_METHODS = [
  defineMethod({
    name: 'threads.list',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'execution-host', teammate: 'refused' },
    params: ThreadsListParams,
    handler: (params, { runtime }) => runtime.parts.threads.listClosed(params.revision)
  })
]
