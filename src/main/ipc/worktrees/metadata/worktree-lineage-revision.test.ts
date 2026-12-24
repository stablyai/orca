import { expect, it } from 'vitest'
import type { StateWriteListener } from '../../../persistence/loading-store/profile-writing/write-scheduling'
import { worktreeLineageRevision } from './worktree-lineage-revision'

it('advances the lineage revision only for writes that can touch lineage', () => {
  const listeners: StateWriteListener[] = []
  const store = {
    onStateWritten: (listener: StateWriteListener) => {
      listeners.push(listener)
      return () => {}
    }
  }
  const write = (domains: readonly string[] | undefined): void => {
    for (const listener of listeners) {
      listener(domains)
    }
  }

  const initial = worktreeLineageRevision(store)
  write(['settings', 'worktreeMeta'])
  const afterUnrelatedWrite = worktreeLineageRevision(store)
  write(['folderWorkspaces', 'crossStoreLineageByChildKey'])
  const afterLineageWrite = worktreeLineageRevision(store)
  write(undefined)
  const afterWholeProfileSave = worktreeLineageRevision(store)

  expect(initial).not.toBeNull()
  expect(afterUnrelatedWrite).toBe(initial)
  expect(afterLineageWrite).not.toBe(initial)
  expect(afterWholeProfileSave).not.toBe(afterLineageWrite)
})
