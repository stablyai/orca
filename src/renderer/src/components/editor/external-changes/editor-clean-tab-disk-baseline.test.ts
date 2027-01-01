// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDiskBaselineSignature } from '#shared/file-write/disk-baseline-signature'
import { stampCleanTabDiskBaseline } from './editor-clean-tab-disk-baseline'

it('keeps a trailing-whitespace draft of a mixed-ending Markdown file across a reload', () => {
  const disk = '# Title\r\n\nbody\r\n'
  // Monaco holds the file with CRLF throughout; the user only added trailing spaces.
  const draft = '# Title\r\n\r\nbody\r\n  '
  useAppStore.setState({
    openFiles: [
      {
        id: 'a',
        filePath: '/repo/a.md',
        relativePath: 'a.md',
        worktreeId: 'wt-1',
        language: 'markdown',
        isDirty: false,
        mode: 'edit',
        lastKnownDiskSignature: getDiskBaselineSignature(disk)
      }
    ],
    editorDrafts: { a: draft }
  })
  stampCleanTabDiskBaseline('a', { content: disk, isBinary: false })
  expect(useAppStore.getState().editorDrafts.a).toBe(draft)
})

it.each([
  ['the same text', 'saved\nunsaved\n', 'saved\n', undefined],
  ['the same text, read before the last save', 'saved\nunsaved\n', 'older\n', 'changed'],
  ['the same text with other line endings', 'saved\r\nunsaved\r\n', 'saved\n', 'changed'],
  ['the same text and more', 'saved\nunsaved\nagent\n', 'saved\n', 'changed'],
  ['the version the edits were typed over', 'saved\n', 'saved\n', undefined]
])('with unsaved text, a file holding %s', (id, disk, savedAtReadStart, mark) => {
  const saved = getDiskBaselineSignature('saved\n')
  useAppStore.setState({
    openFiles: [
      {
        id,
        filePath: '/repo/b.md',
        relativePath: 'b.md',
        worktreeId: 'wt-1',
        language: 'markdown',
        isDirty: true,
        mode: 'edit',
        lastKnownDiskSignature: saved
      }
    ],
    editorDrafts: { [id]: 'saved\nunsaved\n' }
  })
  stampCleanTabDiskBaseline(
    id,
    { content: disk, isBinary: false },
    undefined,
    getDiskBaselineSignature(savedAtReadStart)
  )
  const tab = useAppStore.getState().openFiles[0]
  expect(tab?.externalMutation).toBe(mark)
  // A save may replace only this version, so a marked file must keep the old one.
  expect(tab?.lastKnownDiskSignature).toBe(mark ? saved : getDiskBaselineSignature(disk))
  expect(useAppStore.getState().editorDrafts[id]).toBe('saved\nunsaved\n')
})
