import * as z from 'zod'
import { rpcResultVariant } from './rpc-operation-result-reader'
import { defineRpcOperation } from './rpc-operation'

// Share descriptors with the compile fence outside *.test.ts so the app typecheck includes them.

const WORKSPACE_ROWS_SCHEMA = z.object({
  worktrees: z.array(z.object({ id: z.string() }))
})

export type WorkspaceRows = z.output<typeof WORKSPACE_ROWS_SCHEMA>

export const workspaceRowsReader = rpcResultVariant('rows', WORKSPACE_ROWS_SCHEMA)

// Keep distinct acceptance families even when they use the same method.
export const workspaceListOrNull = defineRpcOperation({
  name: 'test.workspaceListOrNull',
  method: 'worktree.ps',
  acceptance: 'object-result-or-null',
  barrier: 'on-settle',
  read: workspaceRowsReader
})

export const worktreePsProbe = defineRpcOperation({
  name: 'test.worktreePsProbe',
  method: 'worktree.ps',
  acceptance: 'method-not-found-refusal',
  barrier: 'on-settle'
})

export const pushTestWithoutParams = defineRpcOperation({
  name: 'test.pushTestWithoutParams',
  method: 'notifications.testPush',
  acceptance: 'method-not-found-refusal',
  barrier: 'on-settle'
})
