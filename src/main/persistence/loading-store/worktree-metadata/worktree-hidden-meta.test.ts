// Hiding a workspace is one metadata stamp; showing it again leaves no trace behind.
import { describe, expect, it } from 'vitest'
import { mergeWorktree } from '../../../ipc/worktrees/metadata/worktree-metadata-merge'
import { mergeWorktreeMetaForWrite } from './worktree-meta-write-normalization'

const git = {
  path: '/work/feature',
  head: 'abc',
  branch: 'refs/heads/feature',
  isBare: false,
  isMainWorktree: false
}

describe('the hidden-workspace stamp in metadata', () => {
  it('saves a hide, and a show drops the field instead of saving null', () => {
    const hidden = mergeWorktreeMetaForWrite(undefined, { hiddenAt: 1700 })
    expect(hidden.hiddenAt).toBe(1700)

    const shown = mergeWorktreeMetaForWrite(hidden, { hiddenAt: null })
    expect(shown).not.toHaveProperty('hiddenAt')
    // An unrelated write keeps an existing hide.
    expect(mergeWorktreeMetaForWrite(hidden, { comment: 'wip' }).hiddenAt).toBe(1700)
  })

  it('lists the stamp on the worktree the sidebar reads, and nothing when unset', () => {
    const meta = mergeWorktreeMetaForWrite(undefined, { hiddenAt: 1700 })
    expect(mergeWorktree('repo', git, meta).hiddenAt).toBe(1700)
    expect(mergeWorktree('repo', git, undefined)).not.toHaveProperty('hiddenAt')
  })
})
