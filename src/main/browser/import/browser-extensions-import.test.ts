import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { isSafeRelativeSubpath } from './browser-extensions-discovery'

const tempDirs: string[] = []

afterEach(async () => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()
    if (dir) {
      await rm(dir, { recursive: true, force: true })
    }
  }
})

describe('classifyChromiumProfileExtensions', () => {
  it('rejects path traversal and absolute candidates in isSafeRelativeSubpath', () => {
    const root = join(tmpdir(), 'profile', 'Extensions')
    expect(isSafeRelativeSubpath(root, '..')).toBeNull()
    expect(isSafeRelativeSubpath(root, '../Preferences')).toBeNull()
    expect(isSafeRelativeSubpath(root, 'a/../../Preferences')).toBeNull()
    expect(isSafeRelativeSubpath(root, join(tmpdir(), 'outside'))).toBeNull()
    expect(isSafeRelativeSubpath(root, 'ext\0/1.0')).toBeNull()
    expect(isSafeRelativeSubpath(root, 'ext/1.0_0')).toBe(join(root, 'ext', '1.0_0'))
    expect(isSafeRelativeSubpath(root, '..extra')).toBe(join(root, '..extra'))
    expect(isSafeRelativeSubpath(root, '..local/1.0_0')).toBe(join(root, '..local', '1.0_0'))
  })
})
