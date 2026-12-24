import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { isWithinDirectory } from './stamped-git-config-parser'

describe('isWithinDirectory', () => {
  const dir = path.join(path.resolve('repo'), '.git')

  it.each([
    { label: 'exact directory', filePath: dir, expected: true },
    { label: 'direct child starting with ..', filePath: path.join(dir, '..extra'), expected: true },
    {
      label: 'nested child under .. directory',
      filePath: path.join(dir, '..local', 'cfg'),
      expected: true
    },
    { label: 'parent directory', filePath: path.dirname(dir), expected: false },
    { label: 'sibling directory', filePath: path.join(dir, '..', 'other'), expected: false }
  ])('$label -> $expected', ({ filePath, expected }) => {
    expect(isWithinDirectory(filePath, dir)).toBe(expected)
  })
})
