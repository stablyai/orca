import { expect, it } from 'vitest'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { RuntimeStore } from '../../construction/runtime-store-contract'
import type { Worktree } from '../../../../shared/worktree/types'
import { createBranchSwitchHost } from './runtime-branch-switch-host'

function recordSwitch(detached: boolean) {
  let meta = mergeWorktreeMetaForWrite(undefined, {
    linkedPR: 42,
    pushTarget: { remoteName: 'contributor', branchName: 'fix-typo' }
  })
  let notified = 0
  const store = {
    getWorktreeMetaForHost: () => meta,
    getWorktreeMeta: () => meta,
    setWorktreeMeta: (_: unknown, updates: Parameters<typeof mergeWorktreeMetaForWrite>[1]) => {
      meta = mergeWorktreeMetaForWrite(meta, updates)
    }
  }
  const sources = {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recordBranchSwitched uses only these store methods.
    getStore: () => store as unknown as RuntimeStore,
    notifyBranchChanged: () => notified++
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recordBranchSwitched reads only getStore and notifyBranchChanged.
  const hostSources = sources as unknown as Parameters<typeof createBranchSwitchHost>[0]
  createBranchSwitchHost(hostSources).recordBranchSwitched(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id, repoId and hostId are read.
    { id: 'r::/repo', repoId: 'r', hostId: 'local' } as Worktree,
    detached
  )
  return [meta.linkedPR, meta.pushTarget?.branchName ?? null, notified]
}

it('keeps the linked PR and push target when checking out a commit (detached HEAD)', () => {
  // Why: the review still owns the worktree while HEAD is detached; clearing it loses the PR link.
  expect(recordSwitch(true)).toEqual([42, 'fix-typo', 1])
})

it('still clears the linked PR and push target when switching to another branch', () => {
  expect(recordSwitch(false)).toEqual([null, null, 1])
})
