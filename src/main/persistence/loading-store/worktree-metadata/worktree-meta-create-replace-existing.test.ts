import { expect, it } from 'vitest'
import {
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import type { TaskSourceContext } from '../../../../shared/work-items/task-source-context'
import type { WorktreeMeta } from '../../../../shared/worktree/meta-types'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'

const hostId: ExecutionHostId = LOCAL_EXECUTION_HOST_ID
const githubTaskSource: TaskSourceContext = {
  kind: 'task-source',
  provider: 'github',
  projectId: 'proj',
  hostId
}
const staleRow = mergeWorktreeMetaForWrite(undefined, {
  instanceId: 'old-instance',
  hostId,
  comment: 'stale note',
  isPinned: true,
  pushTarget: { remoteName: 'fork', branchName: 'stale-branch', remoteCreated: true },
  linkedPR: 77,
  linkedLinearIssue: 'ENG-1',
  linkedLinearIssueWorkspaceId: 'workspace-1',
  linkedWorkItem: {
    provider: 'github',
    type: 'issue',
    number: 42,
    title: 'Stale',
    url: 'https://github.com/o/r/issues/42'
  },
  linkedTaskSourceContext: githubTaskSource
})

function withoutMintedFields(meta: WorktreeMeta): Partial<WorktreeMeta> {
  const { instanceId: _instanceId, sortOrder: _sortOrder, ...rest } = meta
  return rest
}

it('creates at a reused path exactly as a fresh create', () => {
  const create = { instanceId: 'new-instance', hostId }
  const reused = mergeWorktreeMetaForWrite(staleRow, { ...create, replaceExisting: true })
  expect(reused).not.toHaveProperty('replaceExisting')
  expect(reused.instanceId).toBe('new-instance')
  expect(withoutMintedFields(reused)).toStrictEqual(
    withoutMintedFields(mergeWorktreeMetaForWrite(undefined, create))
  )
})

it('keeps only what a create at a reused path supplies', () => {
  const create = {
    instanceId: 'new-instance',
    hostId,
    comment: 'fresh workspace',
    linkedItems: [
      { provider: 'github' as const, type: 'issue' as const, number: 9 },
      { provider: 'github' as const, type: 'pr' as const, number: 10 }
    ]
  }
  const reused = mergeWorktreeMetaForWrite(staleRow, { ...create, replaceExisting: true })
  expect(withoutMintedFields(reused)).toStrictEqual(
    withoutMintedFields(mergeWorktreeMetaForWrite(undefined, create))
  )
})

it('keeps the row when lineage pruning rotates only the instance id', () => {
  const rotated = mergeWorktreeMetaForWrite(staleRow, { instanceId: 'pruned-instance' })
  expect(rotated.instanceId).toBe('pruned-instance')
  expect(withoutMintedFields(rotated)).toEqual(withoutMintedFields(staleRow))
})
