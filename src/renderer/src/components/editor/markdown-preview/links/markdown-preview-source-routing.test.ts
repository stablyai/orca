import { describe, expect, it } from 'vitest'
import { deriveMarkdownPreviewSourceRoot } from './markdown-preview-source-routing'

describe('deriveMarkdownPreviewSourceRoot', () => {
  it('keeps a literal backslash in a POSIX root instead of folding it into a directory', () => {
    const filePath = '/work/repo\\archive/docs/guide.md'

    expect(deriveMarkdownPreviewSourceRoot(filePath, 'docs/guide.md')).toBe('/work/repo\\archive')
    expect(deriveMarkdownPreviewSourceRoot(filePath, null)).toBe('/work/repo\\archive/docs')
  })

  it('still folds a Windows-spelled path', () => {
    expect(
      deriveMarkdownPreviewSourceRoot('C:\\work\\repo\\docs\\guide.md', 'docs\\guide.md')
    ).toBe('C:/work/repo')
    expect(deriveMarkdownPreviewSourceRoot('C:\\work\\repo\\docs\\guide.md', null)).toBe(
      'C:/work/repo/docs'
    )
  })
})
