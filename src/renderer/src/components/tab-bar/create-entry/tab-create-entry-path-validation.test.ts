import { describe, expect, it } from 'vitest'
import { classifyTabEntryQuery } from './tab-create-entry-classifier'

const emptyFileList = { files: [], loading: false, loadError: null }

describe('new-file path separators', () => {
  it.each([
    ['/home/me/repo', 'notes\\2024.md'],
    ['C:\\Users\\me\\repo', 'notes/2024.md'],
    ['\\\\wsl.localhost\\Ubuntu\\home\\me\\repo', 'notes/2024.md']
  ])('reads a backslash by the path syntax of workspace %s', (workspacePath, relativePath) => {
    expect(classifyTabEntryQuery('notes\\2024.md', emptyFileList, { workspacePath })).toEqual({
      kind: 'new-file',
      relativePath
    })
  })
})
