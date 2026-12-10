import { describe, expect, it } from 'vitest'
import { EXPLORER_WORKTREE_STORAGE_KEY } from './explorer-worktree-store'
import { isPageStorageKey } from '../../mobile-web-shell/page-storage/page-storage-keys'

describe('the Files tab worktree store key', () => {
  it('is in the web shell page-storage allowlist, or the page write is refused', () => {
    expect(isPageStorageKey(EXPLORER_WORKTREE_STORAGE_KEY)).toBe(true)
  })
})
