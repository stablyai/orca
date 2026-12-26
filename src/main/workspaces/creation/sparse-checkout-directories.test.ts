import { describe, expect, it } from 'vitest'
import {
  InvalidSparseDirectoryError,
  normalizeSparseDirectories
} from './sparse-checkout-directories'

describe('normalizeSparseDirectories', () => {
  it('rejects absolute paths and parent-directory traversal', () => {
    for (const invalid of [
      '/packages/app',
      '\\packages\\app',
      'C:\\repo\\app',
      '../secret',
      'a/../b',
      './..'
    ]) {
      expect(() => normalizeSparseDirectories([invalid])).toThrow(InvalidSparseDirectoryError)
    }
  })

  it('returns output that normalizes to itself so saved presets round-trip', () => {
    for (const input of ['./packages/app', 'packages//a b/./c/', '.\\docs\\guide']) {
      const first = normalizeSparseDirectories([input])
      expect(normalizeSparseDirectories(first)).toEqual(first)
    }
    // These would save a value that the next normalization rejects or trims.
    for (const input of ['./C:/repo/app', './\\C:/x', './ packages/app', 'packages/app /.']) {
      expect(() => normalizeSparseDirectories([input])).toThrow(InvalidSparseDirectoryError)
    }
  })
})
