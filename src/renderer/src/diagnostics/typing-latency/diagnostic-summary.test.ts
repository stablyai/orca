import { describe, expect, it } from 'vitest'
import { summarizeWorktreeNesting } from './diagnostic-summary'

describe('summarizeWorktreeNesting', () => {
  it('computes exact nesting depth across POSIX, macOS case-folded, and Windows drive roots', () => {
    expect(
      summarizeWorktreeNesting(
        [
          { path: '/Users/dev/repo', hostId: 'local' },
          { path: '/Users/dev/repo/wt-a', hostId: 'local' },
          { path: '/users/dev/REPO/wt-a/child', hostId: 'local' },
          { path: '/Users/dev/repo-sibling', hostId: 'local' }
        ],
        'darwin'
      )
    ).toEqual({ maxDepth: 2, nestedWorktrees: 2 })

    expect(
      summarizeWorktreeNesting(
        [
          { path: 'C:\\', hostId: 'local' },
          { path: 'C:\\work', hostId: 'local' },
          { path: 'C:\\work\\sub', hostId: 'local' }
        ],
        'win32'
      )
    ).toEqual({ maxDepth: 2, nestedWorktrees: 2 })

    expect(
      summarizeWorktreeNesting(
        [
          { path: '/', hostId: 'local' },
          { path: '/a', hostId: 'local' },
          { path: '/a/b', hostId: 'local' }
        ],
        'linux'
      )
    ).toEqual({ maxDepth: 2, nestedWorktrees: 2 })
  })
})
