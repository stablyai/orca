// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import { useAppStore } from '@/store/index'
import { getDiskBaselineSignature } from '../../../../../shared/file-write/disk-baseline-signature'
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
