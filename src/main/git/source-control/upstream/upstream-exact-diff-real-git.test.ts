import { execFileSync } from 'node:child_process'
import { mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { getUpstreamStatus, invalidateGitUpstreamStatusReads } from './upstream'

let root = ''
let work = ''
let remote = ''

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()
}

async function commitFile(
  cwd: string,
  name: string,
  content: string,
  message: string
): Promise<void> {
  await writeFile(join(cwd, name), content)
  git(cwd, ['add', name])
  git(cwd, ['commit', '-qm', message])
}

beforeEach(async () => {
  invalidateGitUpstreamStatusReads()
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-upstream-exact-diff-')))
  remote = join(root, 'remote.git')
  work = join(root, 'work')
  git(root, ['init', '-q', '--bare', 'remote.git'])
  git(root, ['init', '-q', 'work'])
  git(work, ['config', 'user.name', 'Orca Test'])
  git(work, ['config', 'user.email', 'orca@example.invalid'])
  git(work, ['remote', 'add', 'origin', remote])
  await commitFile(work, 'file.txt', 'init\n', 'init')
  git(work, ['branch', '-M', 'topic'])
  git(work, ['push', '-q', '-u', 'origin', 'topic'])
})

afterEach(async () => {
  invalidateGitUpstreamStatusReads()
  await rm(root, { recursive: true, force: true })
})

describe('getUpstreamStatus exact twin-diff proof', () => {
  it('rejects whitespace-only divergence inside string literals ("A B" vs "AB")', async () => {
    const other = join(root, 'other')
    git(root, ['clone', '-q', remote, 'other'])
    git(other, ['config', 'user.name', 'Other'])
    git(other, ['config', 'user.email', 'other@example.invalid'])
    git(other, ['checkout', '-q', 'topic'])
    await commitFile(other, 'file.txt', 'name = "A B"\n', 'remote A B')
    git(other, ['push', '-q', 'origin', 'topic'])
    const remoteTip = git(other, ['rev-parse', 'HEAD'])

    git(work, ['fetch', '-q', '--prune'])
    await commitFile(work, 'file.txt', 'name = "AB"\n', 'local AB')

    expect(await getUpstreamStatus(work)).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/topic',
      ahead: 1,
      behind: 1,
      behindCommitsArePatchEquivalent: false,
      upstreamOid: remoteTip
    })
  })

  it('does not let a bare CR followed by a fake commit header hide a whitespace diff', async () => {
    const fakeHeader = `x\rcommit ${'0123456789'.repeat(4)}\n`
    const other = join(root, 'other')
    git(root, ['clone', '-q', remote, 'other'])
    git(other, ['config', 'user.name', 'Other'])
    git(other, ['config', 'user.email', 'other@example.invalid'])
    git(other, ['checkout', '-q', 'topic'])
    await commitFile(other, 'file.txt', `${fakeHeader}name = "A B"\n`, 'remote')
    git(other, ['push', '-q', 'origin', 'topic'])

    git(work, ['fetch', '-q', '--prune'])
    await commitFile(work, 'file.txt', `${fakeHeader}name = "AB"\n`, 'local')

    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
  })

  it('rejects unmatched duplicate upstream commits (multiset)', async () => {
    const other = join(root, 'other')
    git(root, ['clone', '-q', remote, 'other'])
    git(other, ['config', 'user.name', 'Other'])
    git(other, ['config', 'user.email', 'other@example.invalid'])
    git(other, ['checkout', '-q', 'topic'])

    // Remote adds X, reverts X, reapplies X (3 commits); local only has X and Revert.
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
    const other = join(root, 'other')
    git(root, ['clone', '-q', remote, 'other'])
    git(other, ['config', 'user.name', 'Other'])
    git(other, ['config', 'user.email', 'other@example.invalid'])
    git(other, ['checkout', '-q', 'topic'])
    git(other, ['checkout', '-q', '-b', 'side'])
    await commitFile(other, 'side.txt', 'side\n', 'side')
    git(other, ['checkout', '-q', 'topic'])
    git(other, ['merge', '-q', '--no-ff', 'side', '-m', 'merge side'])
    git(other, ['push', '-q', 'origin', 'topic'])

    git(work, ['fetch', '-q', '--prune'])
    await commitFile(work, 'side.txt', 'side\n', 'flat side')
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
  })

  it('rejects CRLF vs LF differences on changed lines while accepting exact CRLF rebased twins', async () => {
    await commitFile(
      work,
      'crlf.txt',
      'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\n',
      'seed crlf'
    )
    git(work, ['branch', 'base'])
    await commitFile(
      work,
      'crlf.txt',
      'one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nname = "A B"\r\n',
      'crlf change'
    )
    git(work, ['push', '-q', 'origin', 'topic'])

    git(work, ['checkout', '-q', 'base'])
    await commitFile(
      work,
      'crlf.txt',
      'ONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\n',
      'base edit'
    )
    git(work, ['checkout', '-q', 'topic'])
    git(work, ['rebase', '-q', 'base'])
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(true)

    await writeFile(join(work, 'crlf.txt'), 'ONE\r\ntwo\r\nthree\r\nfour\r\nfive\r\nname = "A B"\n')
    git(work, ['add', 'crlf.txt'])
    git(work, ['commit', '-q', '--amend', '--no-edit'])
    expect((await getUpstreamStatus(work)).behindCommitsArePatchEquivalent).toBe(false)
  })

  it('still recognizes genuinely rebased commits with identical diffs', async () => {
    await commitFile(work, 'doc.txt', 'top\n1\n2\n3\n4\n5\nbottom\n', 'seed doc')
    git(work, ['branch', 'base'])
    await commitFile(work, 'doc.txt', 'top\n1\n2\n3\n4\n5\nbottom-feature\n', 'feature')
    git(work, ['push', '-q', 'origin', 'topic'])
    const pushedTip = git(work, ['rev-parse', 'HEAD'])

    git(work, ['checkout', '-q', 'base'])
    await commitFile(work, 'doc.txt', 'top-rebased\n1\n2\n3\n4\n5\nbottom\n', 'base move')
    git(work, ['checkout', '-q', 'topic'])
    git(work, ['rebase', '-q', 'base'])

    expect(await getUpstreamStatus(work)).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/topic',
      ahead: 2,
      behind: 1,
      behindCommitsArePatchEquivalent: true,
      upstreamOid: pushedTip
    })
  })
})
