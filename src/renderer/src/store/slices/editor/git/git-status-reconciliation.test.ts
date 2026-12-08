import { expect, it } from 'vitest'
import type { OpenFile } from '../types/open-file'
import { reconcileOpenFilesForStatus } from './git-status-reconciliation'

function stagedDiff(editorIdScope?: string): OpenFile {
  return {
    id: editorIdScope ?? 'anchor',
    filePath: '/workspace/backend/new.ts',
    relativePath: 'new.ts',
    worktreeId: 'task-folder',
    language: 'typescript',
    isDirty: false,
    mode: 'diff',
    diffSource: 'staged',
    ...(editorIdScope ? { editorIdScope } : {})
  }
}

it('does not copy anchor rename metadata into a repository-scoped diff', () => {
  const files = [stagedDiff('backend'), stagedDiff()]
  const result = reconcileOpenFilesForStatus(
    files,
    'task-folder',
    [{ path: 'new.ts', oldPath: 'old.ts', status: 'renamed', area: 'staged' }],
    true
  )

  expect(result[0]?.branchOldPath).toBeUndefined()
  expect(result[1]?.branchOldPath).toBe('old.ts')
})
