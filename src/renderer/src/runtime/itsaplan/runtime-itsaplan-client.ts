import type { ItsaplanClient } from './itsaplan-client-contract'
import { rowLessSourceTarget } from '../hosts/selection/default-creation-host'
import type { RowLessSource as RuntimeItsaplanSettings } from '../hosts/selection/default-creation-host'
import type { RuntimeClientTarget } from '#shared/remote-runtime/host-catalog/runtime-client-target'
import { callRuntimeRpc } from '../rpc/calls/runtime-rpc-call'

const REQUEST_TIMEOUT_MS = 30_000
const ADMIN_TIMEOUT_MS = 15_000

export function createRuntimeItsaplanClient(settings: RuntimeItsaplanSettings): ItsaplanClient {
  return createItsaplanClientForTarget(rowLessSourceTarget(settings))
}

export function createItsaplanClientForTarget(target: RuntimeClientTarget): ItsaplanClient {
  const call = <T>(
    method: keyof ItsaplanClient,
    args?: unknown,
    timeoutMs = REQUEST_TIMEOUT_MS
  ): Promise<T> => callRuntimeRpc<T>(target, `itsaplan.${method}`, args, { timeoutMs })

  return {
    detectApiUrl: (args) => call('detectApiUrl', args),
    connect: (args) => call('connect', args),
    disconnect: async () => {
      await call('disconnect', undefined, ADMIN_TIMEOUT_MS)
    },
    status: () => call('status', undefined, ADMIN_TIMEOUT_MS),
    testConnection: () => call('testConnection'),
    listProjects: (args) => call('listProjects', args),
    getProjectMetadata: (args) => call('getProjectMetadata', args),
    listIssues: (args) => call('listIssues', args),
    getIssue: (args) => call('getIssue', args),
    createIssue: (args) => call('createIssue', args),
    updateIssue: (args) => call('updateIssue', args),
    addComment: (args) => call('addComment', args)
  }
}
