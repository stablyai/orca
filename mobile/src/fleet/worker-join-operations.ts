import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../transport/rpc/rpc-operation-result-reader'
import { WORKER_JOIN_METHODS } from '../../../src/shared/orchestration/worker-join/worker-join-methods'
import type { RpcMethodName } from '../../../src/shared/rpc-contract/rpc-params-catalog.generated'

// The coordinator's own contract (worker-join-contract.ts); lists are read as arrays of it.
function operation<Method extends RpcMethodName>(name: string, method: Method) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name,
      method,
      acceptance: 'require-result-or-throw-message',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant(name, z.unknown())
    })
  )
}

export const workerJoinLinkCreate = operation(
  'orchestration.worker-join-link-create',
  WORKER_JOIN_METHODS.linkCreate
)
export const workerJoinLinkList = operation(
  'orchestration.worker-join-link-list',
  WORKER_JOIN_METHODS.linkList
)
export const workerJoinLinkRevoke = operation(
  'orchestration.worker-join-link-revoke',
  WORKER_JOIN_METHODS.linkRevoke
)
export const joinedWorkerList = operation(
  'orchestration.joined-worker-list',
  WORKER_JOIN_METHODS.workerList
)
export const joinedWorkerRemove = operation(
  'orchestration.joined-worker-remove',
  WORKER_JOIN_METHODS.workerRemove
)
export const joinablePoolCreate = operation(
  'orchestration.joinable-pool-create',
  WORKER_JOIN_METHODS.poolCreate
)
export const joinablePoolList = operation(
  'orchestration.joinable-pool-list',
  WORKER_JOIN_METHODS.poolList
)
export const joinablePoolInstallCommand = operation(
  'orchestration.joinable-pool-install-command',
  WORKER_JOIN_METHODS.poolInstallCommand
)
export const joinablePoolDelete = operation(
  'orchestration.joinable-pool-delete',
  WORKER_JOIN_METHODS.poolDelete
)
export const joinablePoolUpdate = operation(
  'orchestration.joinable-pool-update',
  WORKER_JOIN_METHODS.poolUpdate
)
export const joinablePoolUpgradeCommand = operation(
  'orchestration.joinable-pool-upgrade-command',
  WORKER_JOIN_METHODS.poolUpgradeCommand
)
