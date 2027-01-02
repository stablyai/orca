import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gitPullRebaseFromBase } from '../../remotes/remote-rebase'
import { getUpstreamStatus, invalidateGitUpstreamStatusReads } from './upstream'

let root = ''
let work = ''
let remote = ''
const git = (cwd: string, args: string[]): string =>
  execFileSync('git', ['-c', 'commit.gpgSign=false', '-c', 'core.autocrlf=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()
async function commitFile(cwd: string, name: string, content: string, msg = name): Promise<void> {
  await writeFile(join(cwd, name), content)
  git(cwd, ['add', name])
  git(cwd, ['commit', '-qm', msg])
}
beforeEach(async () => {
  // A developer's global remote.pushDefault would change where plain Push lands.
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  invalidateGitUpstreamStatusReads()
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-upstream-exact-diff-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
  remote = join(root, 'remote.git')
  work = join(root, 'work')
  git(root, ['init', '-q', '--bare', 'remote.git'])
  git(root, ['init', '-q', 'work'])
  git(work, ['config', 'user.name', 'Orca Test'])
  git(work, ['config', 'user.email', 'orca@example.invalid'])
  git(work, ['config', 'core.autocrlf', 'false'])
  git(work, ['remote', 'add', 'origin', remote])
  await commitFile(work, 'file.txt', 'init\n', 'init')
  git(work, ['branch', '-M', 'topic'])
  git(work, ['push', '-q', '-u', 'origin', 'topic'])
})
afterEach(async () => {
  vi.unstubAllEnvs()
  invalidateGitUpstreamStatusReads()
  await rm(root, { recursive: true, force: true })
})
function cloneTopic(): string {
  const other = join(root, 'other')
  git(root, ['clone', '-q', remote, 'other'])
  git(other, ['config', 'user.name', 'Other'])
  git(other, ['config', 'user.email', 'other@example.invalid'])
  git(other, ['checkout', '-q', 'topic'])
  return other
}

describe('getUpstreamStatus exact twin-diff proof', () => {
  it('rejects whitespace divergence ("A B" vs "AB") and flags patch-id collision even with extra upstream commits', async () => {
    const other = cloneTopic()
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    const remoteTip = git(other, ['rev-parse', 'HEAD'])

    git(work, ['fetch', '-q', '--prune'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')
    const localTip = git(work, ['rev-parse', 'HEAD'])
    expect(await getUpstreamStatus(work)).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/topic',
      ahead: 1,
      behind: 1,
      behindCommitsArePatchEquivalent: false,
      hasPatchIdCollision: true,
      pushesToUpstream: true,
      headOid: localTip,
      upstreamOid: remoteTip
    })

    await commitFile(other, 'extra.txt', 'extra\n', 'remote extra')
    git(other, ['push', '-q', 'origin', 'topic'])
    git(work, ['fetch', '-q', '--prune'])
    expect(await getUpstreamStatus(work)).toMatchObject({
      behindCommitsArePatchEquivalent: false,
      hasPatchIdCollision: true
    })
  })

  it('does not let a bare CR followed by a fake commit header hide a whitespace diff', async () => {
    const fakeHeader = `x\rcommit ${'0123456789'.repeat(4)}\n`
    const other = cloneTopic()
    await commitFile(other, 'file.txt', `${fakeHeader}name = "A B"\n`, 'remote')
    git(other, ['push', '-q', 'origin', 'topic'])
    git(work, ['fetch', '-q', '--prune'])
    await commitFile(work, 'file.txt', `${fakeHeader}name = "AB"\n`, 'local')
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
  })

  it('rejects unmatched duplicate upstream commits (multiset)', async () => {
    const other = cloneTopic()
    await commitFile(other, 'dup.txt', 'x\n', 'add x')
    git(other, ['revert', '--no-edit', 'HEAD'])
    await commitFile(other, 'dup.txt', 'x\n', 'reapply x')
    git(other, ['push', '-q', 'origin', 'topic'])
    git(work, ['fetch', '-q', '--prune'])
    await commitFile(work, 'dup.txt', 'x\n', 'local add x')
    git(work, ['revert', '--no-edit', 'HEAD'])
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
  })

  it('rejects upstream merge commits even when local has equivalent flat commits', async () => {
    const other = cloneTopic()
    git(other, ['checkout', '-q', '-b', 'side'])
    await commitFile(other, 'side.txt', 'side\n', 'side')
    git(other, ['checkout', '-q', 'topic'])
    git(other, ['merge', '-q', '--no-ff', 'side', '-m', 'merge side'])
    git(other, ['push', '-q', 'origin', 'topic'])
    git(work, ['fetch', '-q', '--prune'])
    await commitFile(work, 'side.txt', 'side\n', 'flat side')
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
  })

  it('accepts exact CRLF rebased twins across shifted hunk lines while rejecting CRLF vs LF differences', async () => {
    const seed = 'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\n'
    await commitFile(work, 'crlf.txt', seed)
    git(work, ['branch', 'base'])
    await commitFile(work, 'crlf.txt', seed.replace('six', 'name = "A B"'))
    git(work, ['push', '-q', 'origin', 'topic'])
    const pushedTip = git(work, ['rev-parse', 'HEAD'])
    git(work, ['checkout', '-q', 'base'])
    await commitFile(work, 'crlf.txt', `zero\r\n${seed.replace('one', 'ONE')}`)
    git(work, ['checkout', '-q', 'topic'])
    git(work, ['rebase', '-q', 'base'])
    const rebasedTip = git(work, ['rev-parse', 'HEAD'])
    expect(await getUpstreamStatus(work)).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/topic',
      ahead: 2,
      behind: 1,
      behindCommitsArePatchEquivalent: true,
      headOid: rebasedTip,
      upstreamOid: pushedTip
    })
    await writeFile(
      join(work, 'crlf.txt'),
      'zero\r\nONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nname = "A B"\n'
    )
    git(work, ['add', 'crlf.txt'])
    git(work, ['commit', '-q', '--amend', '--no-edit'])
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
  })
})

describe('getUpstreamStatus after a rebase from Orca', () => {
  /** topic is pushed, then rebased over a conflicting main; the conflict is finished with plain Git. */
  async function rebaseOverConflict(other: string): Promise<void> {
    await commitFile(work, 'file.txt', 'mine\n', 'my edit')
    git(work, ['push', '-q', 'origin', 'topic'])
    git(other, [
      'checkout',
      '-q',
      '-b',
      'main',
      git(other, ['rev-list', '--max-parents=0', 'HEAD'])
    ])
    await commitFile(other, 'file.txt', 'main\n', 'main edit')
    git(other, ['push', '-q', 'origin', 'main'])
    await expect(gitPullRebaseFromBase(work, 'origin/main')).rejects.toThrow()
    await writeFile(join(work, 'file.txt'), 'main and mine\n')
    git(work, ['add', 'file.txt'])
    git(work, ['-c', 'core.editor=true', 'rebase', '--continue'])
  }

  it('reports only old copies upstream until someone else pushes', async () => {
    const other = cloneTopic()
    await rebaseOverConflict(other)
    expect(await getUpstreamStatus(work)).toMatchObject({
      behindCommitsArePatchEquivalent: true,
      orcaRebasedUpstream: true
    })

    git(other, ['checkout', '-q', 'topic'])
    git(other, ['pull', '-q', '--ff-only'])
    await commitFile(other, 'team.txt', 'teammate\n')
    git(other, ['push', '-q', 'origin', 'topic'])
    git(work, ['fetch', '-q'])
    const pushed = await getUpstreamStatus(work)
    expect(pushed.behindCommitsArePatchEquivalent).toBe(false)
    expect(pushed.orcaRebasedUpstream).toBeUndefined()
  })

  it("stops reporting old copies once a teammate's commit is dropped here", async () => {
    const other = cloneTopic()
    await commitFile(other, 'team.txt', 'teammate\n')
    git(other, ['push', '-q', 'origin', 'topic'])
    git(work, ['pull', '-q', '--ff-only'])
    await rebaseOverConflict(other)
    expect((await getUpstreamStatus(work)).orcaRebasedUpstream).toBe(true)

    git(work, ['reset', '-q', '--hard', 'origin/main'])
    await commitFile(work, 'later.txt', 'later\n')
    const dropped = await getUpstreamStatus(work)
    expect(dropped.behindCommitsArePatchEquivalent).toBe(false)
    expect(dropped.orcaRebasedUpstream).toBeUndefined()
  })
})
