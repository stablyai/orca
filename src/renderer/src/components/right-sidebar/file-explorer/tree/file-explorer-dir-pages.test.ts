import { describe, expect, it } from 'vitest'
import { fileExplorerDirDepth } from './file-explorer-dir-pages'

describe('fileExplorerDirDepth', () => {
  it('keeps a backslash inside a POSIX folder name', () => {
    expect(fileExplorerDirDepth('/repo', '/repo/docs\\drafts')).toBe(0)
  })

  it('splits on backslashes under a Windows root', () => {
    expect(fileExplorerDirDepth('C:\\repo', 'C:\\repo\\a\\b')).toBe(1)
  })
})
