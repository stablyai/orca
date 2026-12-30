import * as z from 'zod'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../../transport/rpc/rpc-operation-result-reader'
import type { RpcMethodName } from '../../../../../src/shared/rpc-contract/rpc-params-catalog.generated'

function openingRead<Method extends RpcMethodName, Schema extends z.ZodType>(
  method: Method,
  schema: Schema
) {
  return bindDeferredRpcOperation(
    defineRpcOperation({
      name: `chat.open:${method}`,
      method,
      acceptance: 'require-result-or-throw-message',
      barrier: 'after-caller-barrier',
      read: rpcResultVariant('chat-open', schema)
    })
  )
}
const partyLocationResult = z.object({
  location: z
    .discriminatedUnion('kind', [
      z.object({
        kind: z.literal('chat'),
        sessionId: z.string().min(1),
        worktreeId: z.string().min(1)
      }),
      z.object({
        kind: z.literal('terminal'),
        handle: z.string().min(1),
        environmentId: z.string().min(1).optional(),
        peerFingerprint: z.string().min(1).optional()
      })
    ])
    .nullable(),
  lost: z.enum(['chat', 'terminal']).optional(),
  pairedServer: z.string().min(1).optional(),
  pairedServerFingerprint: z.string().min(1).optional()
})
export const structuredOpenLocation = openingRead(
  'orchestration.partyLocation',
  partyLocationResult
)
export const structuredOpenParty = openingRead('orchestration.partyOpen', partyLocationResult)
export const structuredOpenReveal = openingRead(
  'agentSession.reveal',
  z.union([
    z.object({
      ok: z.literal(true),
      sessionId: z.string().min(1),
      workspaceId: z.string().min(1),
      agent: z.string().min(1),
      readable: z.boolean(),
      tabless: z.literal(true).optional(),
      title: z.string().optional()
    }),
    z.object({
      ok: z.literal(false),
      refusal: z.object({ code: z.string(), details: z.unknown().optional() })
    })
  ])
)
export const structuredOpenTabs = openingRead(
  'session.tabs.list',
  z.object({
    tabs: z.array(
      z.looseObject({
        type: z.string(),
        id: z.string().min(1),
        sessionId: z.string().optional(),
        agent: z.string().optional()
      })
    )
  })
)

export const structuredSessionWorkers = openingRead(
  'orchestration.sessionWorkers',
  z.object({
    workers: z.array(
      z.looseObject({
        host: z.enum(['local', 'remote']),
        dispatchId: z.string().min(1),
        chatSessionId: z.string().nullable(),
        worktreeId: z.string().nullable()
      })
    )
  })
)
