import { describe, expect, it } from 'vitest'
import type { GitStatusEntry } from '../../../../../../shared/git/status/git-status-types'
import type { OpenFile } from '../types/open-file'
import {
  areGitStatusEntriesEqual,
  reconcileOpenFilesForStatus,
  toOpenConflictMetadata
} from './git-status-reconciliation'

const conflictEntry = (status: GitStatusEntry['status']): GitStatusEntry => ({
  path: 'a.txt',
  status,
  area: 'unstaged',
  conflictKind: 'both_modified',
  conflictStatus: 'unresolved',
  conflictStatusSource: 'git'
})

const openTab = (entry: GitStatusEntry): OpenFile => ({
  id: '/repo/a.txt',
  filePath: '/repo/a.txt',
  relativePath: 'a.txt',
  worktreeId: 'wt',
  language: 'plaintext',
  isDirty: true,
  mode: 'edit',
  conflict: toOpenConflictMetadata(entry)
})

describe('reconcileOpenFilesForStatus conflict tabs', () => {
  it('keeps an open editable tab editable when its file is deleted, and keeps it once resolved', () => {
    const tab = openTab(conflictEntry('modified'))
    const [afterDelete] = reconcileOpenFilesForStatus([tab], 'wt', [conflictEntry('deleted')], true)
    expect(afterDelete.conflict?.kind).toBe('conflict-editable')

    expect(reconcileOpenFilesForStatus([afterDelete], 'wt', [], true)).toEqual([
      { ...afterDelete, conflict: undefined }
    ])
  })

  it('turns a clean conflict tab into a placeholder when its file is deleted', () => {
    const tab = openTab(conflictEntry('modified'))
    const [afterDelete] = reconcileOpenFilesForStatus(
      [{ ...tab, isDirty: false }],
      'wt',
      [conflictEntry('deleted')],
      true
    )
    expect(afterDelete.conflict?.kind).toBe('conflict-placeholder')
  })

  it('keeps a dirty plain tab editable when its UU file is deleted', () => {
    const plainTab = { ...openTab(conflictEntry('modified')), conflict: undefined }
    expect(toOpenConflictMetadata(conflictEntry('deleted'), plainTab)?.kind).toBe(
      'conflict-editable'
    )
  })

  it('still opens a missing conflicted file as a placeholder and drops it once resolved', () => {
    const tab = { ...openTab(conflictEntry('deleted')), isDirty: false }
    expect(tab.conflict?.kind).toBe('conflict-placeholder')
    expect(reconcileOpenFilesForStatus([tab], 'wt', [conflictEntry('deleted')], true)).toEqual([
      tab
    ])
    expect(reconcileOpenFilesForStatus([tab], 'wt', [], true)).toEqual([])
  })

  it('keeps a dirty placeholder tab once its conflict resolves', () => {
    const tab = openTab(conflictEntry('deleted'))
    expect(reconcileOpenFilesForStatus([tab], 'wt', [], true)).toEqual([
      { ...tab, conflict: undefined }
    ])
  })
})

describe('areGitStatusEntriesEqual', () => {
  it('treats an index-only rewrite as a status change', () => {
    // `git restore --staged --source=<ref>` keeps the row at MM; only porcelain v2's hI moves.
    const staged = (indexOid: string): GitStatusEntry[] => [
      { path: 'a.txt', status: 'modified', area: 'staged', indexOid }
    ]
    expect(areGitStatusEntriesEqual(staged('aaaa'), staged('bbbb'))).toBe(false)
  })
})
