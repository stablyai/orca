import { describe, expect, it } from 'vitest'
import type { FileContent } from '../../loading/editor-panel-content-types'
import { updateStaleEditorText } from './editor-buffer-adapter'

const loaded: FileContent = { content: '# Title\n\nold', isBinary: false }
const other: FileContent = { content: 'other', isBinary: false }

describe('updateStaleEditorText', () => {
  it('replaces the stale entry with the saved text', () => {
    const cache = { tab: loaded, other }
    const next = updateStaleEditorText(cache, 'tab', '# Title\n\nnew')
    expect(next.tab).toEqual({ content: '# Title\n\nnew', isBinary: false })
    expect(next.other).toBe(other)
    expect(cache.tab).toBe(loaded)
  })

  it('keeps the same cache when the saved text already matches', () => {
    const cache = { tab: loaded }
    expect(updateStaleEditorText(cache, 'tab', loaded.content)).toBe(cache)
  })

  it('returns the same cache when the entry is not loaded', () => {
    const cache = { other }
    expect(updateStaleEditorText(cache, 'tab', 'new')).toBe(cache)
  })

  it.each<[string, FileContent, string | undefined]>([
    ['no saved text', loaded, undefined],
    ['a binary read', { content: '', isBinary: true }, 'new'],
    ['a failed read', { content: '', isBinary: false, loadError: 'EACCES' }, 'new'],
    [
      'a partial CSV preview',
      {
        content: 'a,b',
        isBinary: false,
        csvPreview: {
          readArgs: { target: { kind: 'local' }, filePath: '/tmp/a.csv' },
          snapshot: { size: 3, isDirectory: false, mtime: 1 }
        }
      },
      'new'
    ]
  ])('deletes the entry for %s', (_label, entry, savedContent) => {
    const next = updateStaleEditorText({ tab: entry, other }, 'tab', savedContent)
    expect(next).toEqual({ other })
  })
})
