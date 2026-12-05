import type { DiffComment } from '../../../../../shared/file-review/diff-comment-types'
import type { FolderWorkspace } from '../../../../../shared/folder-workspaces/folder-workspace-types'
import {
  applyDiffCommentWrite,
  type DiffCommentBaseMutation
} from '../../../../../shared/file-review/diff-comment-mutation'
import type {
  FolderDiffCommentMergeRequest,
  FolderDiffCommentReceipt
} from '../../../../../shared/file-review/folder-diff-comment-merge'
import { mergeFolderDiffCommentsOnHost } from '../../../../../shared/file-review/folder-diff-comment-merge-operation'
import { makeFolderWorkspace } from '@/components/sidebar/workspace-creation/folder/folder-workspace-composer-submit-fixtures'

export type HostKind = 'local' | 'paired' | 'paired-older'

export type OrdinaryUpdates = { diffComments?: DiffComment[] } & DiffCommentBaseMutation

type WriteMode = 'ok' | 'refuse' | 'drop-ack'
// A merge lands, then answers with a receipt for another request, or with no full note list.
type MergeMode = WriteMode | 'bad-reply' | 'no-snapshot'

export type ModelHost = {
  row: FolderWorkspace
  supportsMerge: boolean
  clock: number
  effects: { ordinary: number; merges: number; reads: number }
  nextOrdinary: WriteMode
  ordinaryGate: Promise<void> | undefined
  nextMerges: MergeMode[]
  mergeGate: Promise<void> | undefined
  mergeReplyGate: Promise<void> | undefined
  readGate: Promise<void> | undefined
  nextReads: ('ok' | 'fail')[]
  requests: FolderDiffCommentMergeRequest[]
  receipts: FolderDiffCommentReceipt[]
  nextOrdinaryModes: WriteMode[]
  pairedLists: { gate: Promise<void>; sampled: FolderWorkspace }[]
  ordinary(updates: OrdinaryUpdates): FolderWorkspace
  merge(request: FolderDiffCommentMergeRequest): Promise<FolderDiffCommentReceipt>
  peer(edit: (notes: DiffComment[]) => DiffComment[]): void
  notes(): string[]
}

/** One host's folder row and how it answers each kind of note write. */
export function createModelHost(kind: HostKind, saved: DiffComment[]): ModelHost {
  const host: ModelHost = {
    row: makeFolderWorkspace({
      id: 'folder-1',
      folderPath: '/workspace',
      ...(kind === 'local' ? { executionHostId: 'local' as const } : {}),
      diffComments: saved,
      createdAt: 7
    }),
    // An older paired server has no merge method and replaces the list on every update.
    supportsMerge: kind !== 'paired-older',
    clock: 1000,
    effects: { ordinary: 0, merges: 0, reads: 0 },
    /** Next ordinary update: 'refuse' never reaches the host; 'drop-ack' lands, reply lost. */
    nextOrdinary: 'ok',
    /** An ordinary update waits here before it reaches the host. */
    ordinaryGate: undefined,
    /** Next merge-method calls, consumed in order. */
    nextMerges: [],
    mergeGate: undefined,
    mergeReplyGate: undefined,
    /** A read samples the row first, then waits here before its reply is delivered. */
    readGate: undefined,
    /** Next reads, consumed in order: 'fail' never reaches the host. */
    nextReads: [],
    requests: [],
    receipts: [],
    /** Modes for the next ordinary updates, consumed before `nextOrdinary`. */
    nextOrdinaryModes: [],
    /** Paired catalog lists waiting to be answered, each sampled when its fetch started. */
    pairedLists: [],
    ordinary(updates) {
      const mode = host.nextOrdinaryModes.shift() ?? host.nextOrdinary
      host.nextOrdinary = 'ok'
      if (mode === 'refuse') {
        throw new Error('host unreachable')
      }
      host.effects.ordinary += 1
      host.row = {
        ...host.row,
        updatedAt: host.clock--,
        diffComments:
          kind === 'paired-older'
            ? (updates.diffComments ?? host.row.diffComments)
            : applyDiffCommentWrite(host.row.diffComments, updates)
      }
      if (mode === 'drop-ack') {
        throw new Error('connection lost')
      }
      return host.row
    },
    async merge(request) {
      host.requests.push(request)
      if (request.mode === 'read' && host.nextReads.shift() === 'fail') {
        throw new Error('host unreachable')
      }
      if (request.mode !== 'read') {
        await host.mergeGate
      }
      const mode = request.mode === 'read' ? 'ok' : (host.nextMerges.shift() ?? 'ok')
      const receipt = mergeFolderDiffCommentsOnHost(
        {
          rows: () => [host.row],
          visibleRows: () => [host.row],
          assertWritable: () => {
            if (mode === 'refuse') {
              throw new Error('fenced')
            }
          },
          update: (_id, updates) => {
            host.effects.merges += 1
            host.row = {
              ...host.row,
              updatedAt: host.clock--,
              diffComments: applyDiffCommentWrite(host.row.diffComments, updates)
            }
            return host.row
          },
          notify: () => {}
        },
        request
      )
      if (request.mode === 'read') {
        host.effects.reads += 1
        await host.readGate
      } else {
        await host.mergeReplyGate
      }
      if (mode === 'drop-ack') {
        throw new Error('connection lost')
      }
      host.receipts.push(receipt)
      if (mode === 'bad-reply') {
        return { ...receipt, requestId: 'another-request' }
      }
      return mode === 'no-snapshot' && receipt.outcome === 'applied'
        ? { ...receipt, snapshot: undefined }
        : receipt
    },
    /** Another device's save, merged on the host. */
    peer(edit) {
      const current = host.row.diffComments ?? []
      host.row = {
        ...host.row,
        updatedAt: host.clock--,
        diffComments: applyDiffCommentWrite(current, {
          diffComments: edit(current),
          diffCommentsBase: current
        })
      }
    },
    notes() {
      return (host.row.diffComments ?? []).map((entry) => `${entry.id}=${entry.body}`)
    }
  }
  return host
}
