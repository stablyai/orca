import { describe, expect, it } from 'vitest'
import { classifyTabEntryQuery } from './tab-create-entry-classifier'

const fileList = { files: ['docs/readme.md'], loading: false, loadError: null }

describe('new-file path separators', () => {
  it('lets the workspace path, not the client OS, decide what a backslash means', () => {
    const classify = (query: string, workspacePath: string) =>
      classifyTabEntryQuery(query, fileList, { workspacePath })
    const newFile = (relativePath: string) => ({ kind: 'new-file', relativePath })

    expect(classify('notes\\2024.md', '/home/me/repo')).toEqual(newFile('notes\\2024.md'))
    expect(classify('notes\\2024.md', 'C:\\Users\\me\\repo')).toEqual(newFile('notes/2024.md'))
    expect(classify('notes\\2024.md', '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo')).toEqual(
      newFile('notes/2024.md')
    )
    // Windows-style relative input must still open the file it names instead of creating one.
    expect(classify('.\\docs\\readme.md', '/home/me/repo')).toMatchObject({
      kind: 'existing-file',
      relativePath: 'docs/readme.md'
    })
  })
})
