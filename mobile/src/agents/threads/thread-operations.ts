import * as z from 'zod'
import type { ClosedThread } from '../../../../src/shared/threads/thread-wire'
import { salvagingArray } from '../../../../src/shared/validation/zod-salvage'
import { bindDeferredRpcOperation, defineRpcOperation } from '../../transport/rpc/rpc-operation'
import { rpcResultVariant } from '../../transport/rpc/rpc-operation-result-reader'

const closedThread: z.ZodType<ClosedThread> = z.object({
  id: z.string(),
  state: z.enum(['closed', 'done', 'snoozed', 'woke']),
  worktreeId: z.string(),
  workspaceName: z.string(),
  projectName: z.string().optional(),
  agent: z.string(),
  chatSessionId: z.string().optional(),
  providerSessionId: z.string().optional(),
  tabId: z.string().optional(),
  title: z.string(),
  at: z.number(),
  doneAt: z.number().optional(),
  snoozedForMs: z.number().optional(),
  snoozedUntil: z.number().optional(),
  returnedAt: z.number().optional(),
  pullRequest: z.object({ number: z.number(), state: z.string() }).optional()
})

export const threadChangeWrite = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'threads.mobile-change',
    method: 'threads.change',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'thread-change',
      z.object({ change: z.string(), closed: z.literal(true).optional() })
    )
  })
)

export const closedThreadsRead = bindDeferredRpcOperation(
  defineRpcOperation({
    name: 'threads.closed-list',
    method: 'threads.list',
    acceptance: 'require-result-or-throw',
    barrier: 'after-caller-barrier',
    read: rpcResultVariant(
      'closed-threads',
      z.union([
        z.object({ revision: z.string(), unchanged: z.literal(true) }),
        z.object({ revision: z.string(), threads: salvagingArray(closedThread) })
      ])
    )
  })
)
