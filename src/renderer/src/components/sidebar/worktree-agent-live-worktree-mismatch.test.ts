import { describe, expect, it } from 'vitest'
import { findAgentLiveWorktree } from './worktree-agent-live-worktree-mismatch'

const row = (path: string, over: { repoId?: string; hostId?: `ssh:${string}` } = {}) => ({
  id: `${over.repoId ?? 'repo'}::${path}`,
  repoId: 'repo',
  path,
  ...over
})
const main = row('/code/acme')
const scratch = row('/code/acme/.claude/worktrees/login')
const sibling = row('/code/acme-billing')
const known = [main, scratch, sibling]
const find = (cwd: string, own = main, worktrees = known) =>
  findAgentLiveWorktree(cwd, own, worktrees)?.path ?? null

describe('findAgentLiveWorktree', () => {
  it('names the deepest checkout, not the repo around it', () => {
    expect(find('/code/acme/.claude/worktrees/login')).toBe(scratch.path)
    expect(find('/code/acme/.claude/worktrees/login/src')).toBe(scratch.path)
    expect(find('/code/acme', scratch)).toBe(main.path)
  })

  it('stays quiet in its own worktree and outside every known one', () => {
    expect(find('/code/acme/src')).toBeNull()
    expect(find('/code/acme-billing-old')).toBeNull()
    expect(find('/tmp')).toBeNull()
  })

  it('does not name the repo around a checkout that is not listed yet', () => {
    expect(find('/code/acme/.claude/worktrees/new', sibling)).toBeNull()
  })

  it('ignores another repo or host at the same path', () => {
    expect(find(sibling.path, main, [main, row(sibling.path, { repoId: 'other' })])).toBeNull()
    expect(find(sibling.path, main, [main, row(sibling.path, { hostId: 'ssh:box' })])).toBeNull()
  })

  it('matches Windows paths and agents inside WSL', () => {
    const win = [row('C:\\code\\acme'), row('C:\\code\\acme\\.claude\\worktrees\\login')]
    expect(find('c:/code/acme/.claude/worktrees/login/src', win[0], win)).toBe(win[1].path)
    expect(find('/mnt/c/code/acme/.claude/worktrees/login', win[0], win)).toBe(win[1].path)
    const wsl = [
      row('\\\\wsl.localhost\\Ubuntu\\home\\me\\acme'),
      row('\\\\wsl.localhost\\Ubuntu\\home\\me\\acme\\.claude\\worktrees\\login')
    ]
    expect(find('/home/me/acme/.claude/worktrees/login', wsl[0], wsl)).toBe(wsl[1].path)
    expect(find('//wsl.localhost/Ubuntu/home/me/acme/.claude/worktrees/login', wsl[0], wsl)).toBe(
      wsl[1].path
    )
  })
})
