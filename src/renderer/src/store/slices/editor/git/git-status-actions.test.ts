import { expect, it } from 'vitest'
import { StatusPorcelainParser } from '#shared/git/status/git-status-porcelain-parser'
import { canDiscardStatusEntry } from '#shared/source-control/listing/source-control-entry-actions'
import { isPinnedConflictEntry } from '#shared/source-control/listing/source-control-section-order'
import { createEditorStore } from '../editor-slice-test-harness'

it('only marks Object prototype filenames as resolved when explicitly tracked', () => {
  const store = createEditorStore()
  const { setGitStatus, trackConflictPath } = store.getState()
  const parser = new StatusPorcelainParser()
  parser.update('? constructor\n? toString\n? ordinary\n', 0)
  parser.finish()
  setGitStatus('wt-1', { entries: parser.entries, conflictOperation: 'unknown' })

  const entries = store.getState().gitStatusByWorktree['wt-1']
  expect(entries.filter(isPinnedConflictEntry)).toEqual([])
  expect(entries.filter(canDiscardStatusEntry).map((entry) => entry.path)).toEqual([
    'constructor',
    'toString',
    'ordinary'
  ])

  trackConflictPath('wt-1', 'constructor', 'both_modified')
  setGitStatus('wt-1', {
    conflictOperation: 'merge',
    entries: [{ path: 'constructor', area: 'staged', status: 'modified' }]
  })
  expect(store.getState().gitStatusByWorktree['wt-1']).toMatchObject([
    {
      conflictKind: 'both_modified',
      conflictStatus: 'resolved_locally',
      conflictStatusSource: 'session'
    }
  ])
})
