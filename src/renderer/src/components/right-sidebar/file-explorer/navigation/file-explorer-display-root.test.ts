import { describe, expect, it } from 'vitest'
import { getExplorerDisplayDepth } from './file-explorer-display-root'

describe('getExplorerDisplayDepth', () => {
  it('keeps a backslash inside a POSIX folder name', () => {
    expect(getExplorerDisplayDepth('/repo', '/repo/docs\\drafts')).toBe(1)
  })

  it('splits on backslashes under a Windows root', () => {
    expect(getExplorerDisplayDepth('C:\\repo', 'C:\\repo\\a\\b')).toBe(2)
  })
})
