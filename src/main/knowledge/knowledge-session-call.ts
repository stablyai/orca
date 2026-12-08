import { knowledgeRemoteSessionCall } from './knowledge-remote-session-call'
import {
  knowledgeRemoteWorkerOperationSchema,
  type KnowledgeRemoteOperation
} from '../../shared/knowledge/knowledge-remote-protocol'
import { knowledgeRuntime } from './knowledge-runtime'
import { knowledgeSessionAuthority } from './knowledge-session-authority'
import type { RpcContext } from '../runtime/rpc/core'

export async function callKnowledgeSession(
  context: RpcContext,
  operation: KnowledgeRemoteOperation
) {
  const remote = await knowledgeRemoteSessionCall(context, operation)
  if (remote) {
    return remote.value
  }
  const authority = await knowledgeSessionAuthority(context)
  const target = knowledgeRuntime()
  return target.worker.call(
    {
      ...knowledgeRemoteWorkerOperationSchema.parse(operation),
      registryDirectory: target.registryDirectory
    },
    authority
  )
}
