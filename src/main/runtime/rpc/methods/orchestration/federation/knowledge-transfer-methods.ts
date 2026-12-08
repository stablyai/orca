import {
  KnowledgeRemoteReadCallParams,
  KnowledgeRemoteStatusParams,
  KnowledgeRemoteRejectParams,
  KnowledgeRemoteRespondParams
} from '../../../../../../shared/rpc-contract/knowledge-params'
import { knowledgeRemoteCalls } from '../../../../../knowledge/knowledge-remote-runtime'
import { defineOrchestrationMethod } from '../access/orchestration-method-access'
import { requireRuntimePairing } from './peer-mail-methods'

export const ORCHESTRATION_KNOWLEDGE_TRANSFER_METHODS = [
  defineOrchestrationMethod({
    name: 'orchestration.knowledgeReadCall',
    access: { kind: 'localOnly', targets: { callId: 'request' } },
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeRemoteReadCallParams,
    handler: async ({ callId, offset }, context) => {
      const peer = requireRuntimePairing(context)
      const calls = knowledgeRemoteCalls(context.runtime)
      await calls.revalidate(peer, callId)
      return calls.read(peer, callId, offset)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.knowledgeRespond',
    access: { kind: 'localOnly', targets: { callId: 'request' } },
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeRemoteRespondParams,
    handler: async ({ callId, chunk }, context) => {
      const peer = requireRuntimePairing(context)
      const calls = knowledgeRemoteCalls(context.runtime)
      await calls.revalidate(peer, callId)
      return calls.respond(peer, callId, chunk)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.knowledgeCallStatus',
    access: { kind: 'localOnly', targets: { callId: 'request' } },
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeRemoteStatusParams,
    handler: async ({ callId }, context) => {
      const peer = requireRuntimePairing(context)
      const calls = knowledgeRemoteCalls(context.runtime)
      await calls.revalidate(peer, callId)
      return calls.status(peer, callId)
    }
  }),
  defineOrchestrationMethod({
    name: 'orchestration.knowledgeReject',
    access: { kind: 'localOnly', targets: { callId: 'request' } },
    permission: 'workspace',
    share: 'not-shared',
    params: KnowledgeRemoteRejectParams,
    handler: ({ callId, error }, context) =>
      knowledgeRemoteCalls(context.runtime).reject(requireRuntimePairing(context), callId, error)
  })
]
