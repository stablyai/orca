import * as z from 'zod'
import { parseExecutionHostId } from '../../../../src/shared/execution-host/execution-host'
import {
  WORKTREE_PS_PAGED_LIMIT,
  WORKTREE_PS_PAGE_CURSOR_PATTERN,
  WORKTREE_PS_PAGE_MAX_BYTES,
  WORKTREE_PS_PAGE_MAX_ERROR_BYTES,
  hasWorktreePsPage
} from '../../../../src/shared/worktree/catalog/worktree-catalog-pages'
import {
  RUNTIME_RPC_REPLY_IN_PARTS_CODE,
  RUNTIME_RPC_REPLY_STAGED_CODE,
  RUNTIME_RPC_REPLY_TOO_LARGE_CODE
} from '../../../../src/shared/remote-runtime/rpc/runtime-rpc-staged-reply'
import {
  BRIDGE_REFUSALS,
  type BridgeRefusal
} from '../../mobile-web-shell/bridge/protocol/bridge-caps'
import type { RpcResponse } from '../../transport/rpc/rpc-wire-types'
import { getWorktreeRowIdentity } from '../row-presentation/worktree-host-row-identity'
import type { Worktree } from '../workspace-list/workspace-list-types'
import { worktreeCatalogRowSchema } from './worktree-catalog-reply-schema'
import { WorktreeCatalogReadError } from './worktree-catalog-snapshot-client'
import {
  hostedWorktreeCoverageSchema,
  listingHostScopeSchema
} from './hosted-worktree-catalog-listing'

const MAX_BYTES = WORKTREE_PS_PAGE_MAX_BYTES
const bridgeRefusals: ReadonlySet<unknown> = new Set(BRIDGE_REFUSALS)
const oversizedCodes = new Set([
  RUNTIME_RPC_REPLY_TOO_LARGE_CODE,
  RUNTIME_RPC_REPLY_STAGED_CODE,
  RUNTIME_RPC_REPLY_IN_PARTS_CODE
])

export function isPageBridgeRefusal(error: unknown): error is Error & { code: BridgeRefusal } {
  return error instanceof Error && 'code' in error && bridgeRefusals.has(error.code)
}

export function isLegacyOversize(error: unknown): boolean {
  return (
    error instanceof Error &&
    'code' in error &&
    (error.code === 'reply-too-large' ||
      (typeof error.code === 'string' && oversizedCodes.has(error.code)))
  )
}

export function isWorktreePageAnomaly(reply: RpcResponse): boolean {
  return reply.ok ? !hasWorktreePsPage(reply.result) : oversizedCodes.has(reply.error.code)
}

export function receivedWorktreePageRows(reply: RpcResponse): number {
  if (!reply.ok || !reply.result || typeof reply.result !== 'object') {
    return 0
  }
  const { result } = reply
  const full =
    'worktrees' in result && Array.isArray(result.worktrees) ? result.worktrees.length : 0
  const slice =
    'worktreesPage' in result && Array.isArray(result.worktreesPage)
      ? result.worktreesPage.length
      : 0
  const delta =
    'rowsFromBase' in result && Array.isArray(result.rowsFromBase) ? result.rowsFromBase.length : 0
  return full + slice + delta
}
const count = z.number().int().nonnegative()
const rowCount = count.max(WORKTREE_PS_PAGED_LIMIT)
const pagedRow = worktreeCatalogRowSchema.refine(
  (row) =>
    row.worktreeId.length > 0 &&
    (row.hostId === undefined ||
      (typeof row.hostId === 'string' && !!parseExecutionHostId(row.hostId)))
)
const rows = z.array(pagedRow).max(WORKTREE_PS_PAGED_LIMIT)
const snapshotId = z.string().min(1).max(128)
const envelope = {
  snapshotId,
  enumerated: rowCount,
  totalCount: count,
  truncated: z.boolean(),
  coverage: hostedWorktreeCoverageSchema,
  hostScope: listingHostScopeSchema.optional()
}
const terminal = { page: z.strictObject({ done: z.literal(true), maxBytes: z.literal(MAX_BYTES) }) }
const paged = {
  kind: z.literal('full'),
  worktreesPage: rows,
  page: z.strictObject({
    cursor: z.string().regex(WORKTREE_PS_PAGE_CURSOR_PATTERN),
    offset: rowCount,
    total: rowCount,
    done: z.boolean(),
    maxBytes: z.literal(MAX_BYTES)
  })
}
export const firstPage = z.union([
  z.strictObject({ ...envelope, ...terminal, worktrees: rows }),
  z.strictObject({
    ...envelope,
    ...terminal,
    baseSnapshotId: snapshotId,
    rowsFromBase: z.array(z.union([rowCount, pagedRow])).max(WORKTREE_PS_PAGED_LIMIT)
  }),
  z.strictObject({ snapshotId, ...terminal, unchanged: z.literal(true) }),
  z.strictObject({ ...envelope, ...paged })
])
export const continuation = z.strictObject({ snapshotId, ...paged })

export function invalid(): never {
  throw new WorktreeCatalogReadError('invalid_response')
}

export function validCatalogRows(
  worktrees: Worktree[] | null,
  expected: number
): worktrees is Worktree[] {
  return (
    worktrees !== null &&
    worktrees.length === expected &&
    new Set(worktrees.map(getWorktreeRowIdentity)).size === expected
  )
}

export type WorktreePageContinuation = z.output<typeof continuation>

export function pagePayload(
  { raw, bytes }: { raw: RpcResponse; bytes: number },
  runtimeId: string
): unknown {
  if (bytes > (raw.ok ? MAX_BYTES : WORKTREE_PS_PAGE_MAX_ERROR_BYTES)) {
    throw new WorktreeCatalogReadError('page_reply_over_budget')
  }
  if (!raw.ok) {
    throw new WorktreeCatalogReadError(raw.error.code)
  }
  if (raw._meta?.runtimeId !== runtimeId || raw.streaming) {
    return invalid()
  }
  return raw.result
}
