import { describe, expect, it } from 'vitest'
import { explorerWorktreeStorageKey } from './explorer-worktree-store'
import { isPageStorageKey } from '../../mobile-web-shell/page-storage/page-storage-keys'
import { WORKTREE_SEARCH_FROM } from './mobile-file-explorer-worktrees'

describe('the Files tab worktree store key', () => {
  it("names its host, so one host's page never reads another's pick", () => {
    const key = explorerWorktreeStorageKey('host-1')
    expect(key).toBe('orca:fileExplorerWorktrees:host-1')
    expect(key).not.toBe(explorerWorktreeStorageKey('host-2'))
  })

  it('is in the web shell page-storage allowlist, or the page write is refused', () => {
    expect(isPageStorageKey(explorerWorktreeStorageKey('host-1'))).toBe(true)
  })

  it('is not an exact key pages of any host could read', () => {
    expect(isPageStorageKey('orca:fileExplorerWorktrees')).toBe(false)
  })
})

describe('the pick sheet search threshold', () => {
  it('leaves the search field out below it', () => {
    expect(WORKTREE_SEARCH_FROM).toBe(6)
  })
})
