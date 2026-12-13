import { beforeEach, describe, expect, it, vi } from 'vitest'
import { beginGitRefMutation } from '../refs/git-ref-change-signal'
import { trackGitRefMutation } from './git-ref-mutation-state'

vi.mock('../refs/git-ref-change-signal', () => ({
  beginGitRefMutation: vi.fn(() => () => {})
}))

describe('trackGitRefMutation', () => {
  beforeEach(() => {
    vi.mocked(beginGitRefMutation).mockClear()
  })

  it('never broadcasts a ref change for options-only invocations like git --version', () => {
    trackGitRefMutation(['--version'])()
    expect(beginGitRefMutation).not.toHaveBeenCalled()
  })

  it('still broadcasts a ref change for ref-writing subcommands', () => {
    trackGitRefMutation(['commit', '-m', 'x'])
    expect(beginGitRefMutation).toHaveBeenCalledWith(null)
  })
})
