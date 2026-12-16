import { describe, expect, it } from 'vitest'
import { detectFilePathSegments } from './markdown-file-path-detection'

function linkedPaths(text: string): string[] {
  return detectFilePathSegments(text).flatMap((segment) =>
    segment.type === 'file' ? [segment.path] : []
  )
}

describe('phone file path detection next to non-ASCII words', () => {
  it('does not link the tail of a path with a non-ASCII folder', () => {
    // Before the fix these opened /Button.tsx, ber/notes.md and /App.tsx.
    expect(linkedPaths('Edited src/组件/Button.tsx today')).toEqual([])
    expect(linkedPaths('Open über/notes.md')).toEqual([])
    expect(linkedPaths('See src/компоненты/App.tsx')).toEqual([])
  })

  it('still links a path that follows unspaced CJK prose', () => {
    expect(linkedPaths('修改了src/a.ts文件')).toEqual(['src/a.ts'])
    expect(linkedPaths('я правил src/app.ts:3')).toEqual(['src/app.ts:3'])
  })
})
