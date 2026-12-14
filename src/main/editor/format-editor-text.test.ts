import { describe, expect, it } from 'vitest'
import { formatterRelativePath } from './format-editor-text'

describe('formatterRelativePath', () => {
  it.skipIf(process.platform === 'win32')('keeps a literal backslash in a POSIX file name', () => {
    expect(formatterRelativePath('/repo', '/repo/src/report\\draft.ts')).toBe(
      'src/report\\draft.ts'
    )
    expect(formatterRelativePath('/repo', '/repo/.config\\local.json')).toBe('.config\\local.json')
  })

  it.skipIf(process.platform !== 'win32')(
    'folds a Windows worktree path to forward slashes',
    () => {
      expect(formatterRelativePath('C:\\repo', 'C:\\repo\\src\\a.ts')).toBe('src/a.ts')
    }
  )
})
