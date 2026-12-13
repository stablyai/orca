import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { wslAutomountRoots } from '../../../wsl/filesystem/wsl-automount-roots'
import { resolveLocalDroppedPathsForAgent } from './dropped-path-resolution'

const WORKTREE = '\\\\wsl.localhost\\Ubuntu\\home\\me\\repo'
const originalPlatform = Object.getOwnPropertyDescriptor(process, 'platform')

describe('resolveLocalDroppedPathsForAgent', () => {
  beforeEach(() => {
    Object.defineProperty(process, 'platform', { value: 'win32' })
  })

  afterEach(() => {
    wslAutomountRoots.clear()
    if (originalPlatform) {
      Object.defineProperty(process, 'platform', originalPlatform)
    }
  })

  it.each([
    [undefined, '/mnt/c/Users/me/notes.txt'],
    ['/', '/c/Users/me/notes.txt'],
    ['/windir/', '/windir/c/Users/me/notes.txt']
  ])('maps a dropped drive path under the automount root %s', (root, expected) => {
    if (root) {
      wslAutomountRoots.set('ubuntu', root)
    }
    expect(resolveLocalDroppedPathsForAgent(['C:\\Users\\me\\notes.txt'], WORKTREE)).toEqual([
      expected
    ])
  })
})
