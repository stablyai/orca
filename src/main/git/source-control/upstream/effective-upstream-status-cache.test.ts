import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import { gitFetch, gitPull } from '../../remotes/remote'
import * as resolveGitDirModule from '../resolve-git-dir'
import { getStatus } from '../status/status-read'
import { resolveConfiguredGitPushTarget } from '../../../../shared/git/remotes/git-push-target-resolution'
import { hasUsableHostedReviewPushTarget } from '../../../../shared/source-control/hosted-review/hosted-review-push-target'
import { getUpstreamStatus } from './upstream'
import {
  clearEffectiveUpstreamStatusCaches,
  resolveEffectiveUpstreamRepoKey
} from './effective-upstream-status-cache'

let root = ''
let work = ''
let sibling = ''
let pusher = ''

function git(cwd: string, args: string[]): string {
  return execFileSync('git', ['-c', 'commit.gpgSign=false', ...args], {
    cwd,
    stdio: 'pipe',
    encoding: 'utf8'
  }).trim()
}

async function commitFile(cwd: string, name: string): Promise<void> {
  await writeFile(join(cwd, name), `${name}\n`)
  git(cwd, ['add', name])
  git(cwd, ['commit', '-qm', name])
}

/** Holds the first same-name origin ref probe after it has read, so a poll stays pending across a push and Fetch. */
function holdFirstOriginProbe(): {
  probeRead: PromiseWithResolvers<void>
  release: PromiseWithResolvers<void>
} {
  const original = gitRunner.gitExecFileAsync
  const probeRead = Promise.withResolvers<void>()
  const release = Promise.withResolvers<void>()
  let holdFirstProbe = true
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
    const isOriginProbe = args[0] === 'rev-parse' && args.includes('refs/remotes/origin/feat')
    if (!isOriginProbe || !holdFirstProbe) {
      return original(args, options)
    }
    holdFirstProbe = false
    const read = original(args, options)
    await Promise.allSettled([read])
    probeRead.resolve()
    await release.promise
    return read
  })
  return { probeRead, release }
}

const poll = async (cwd: string) =>
  (await getStatus(cwd, { includeLineStats: false })).upstreamStatus

beforeEach(async () => {
  vi.stubEnv('GIT_CONFIG_NOSYSTEM', '1')
  root = await realpath(await mkdtemp(join(tmpdir(), 'orca-upstream-negative-cache-')))
  vi.stubEnv('GIT_CONFIG_GLOBAL', join(root, 'no-global-gitconfig'))
  work = join(root, 'work')
  sibling = join(root, 'sibling')
  pusher = join(root, 'pusher')
  git(root, ['init', '-q', '--bare', '-b', 'main', 'origin.git'])
  await mkdir(pusher)
  git(pusher, ['init', '-q', '-b', 'main'])
  git(pusher, ['config', 'user.name', 'Orca Test'])
  git(pusher, ['config', 'user.email', 'orca@example.invalid'])
  await commitFile(pusher, 'base.txt')
  git(pusher, ['remote', 'add', 'origin', join(root, 'origin.git')])
  git(pusher, ['push', '-q', 'origin', 'main'])
  git(root, ['clone', '-q', join(root, 'origin.git'), 'work'])
  git(work, ['config', 'user.name', 'Orca Test'])
  git(work, ['config', 'user.email', 'orca@example.invalid'])
  git(work, ['worktree', 'add', '-q', '-b', 'feat', sibling, 'main'])
  await commitFile(sibling, 'local.txt')
})

afterEach(async () => {
  clearEffectiveUpstreamStatusCaches()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('no-upstream status cache after Fetch', () => {
  it('keeps the upstream Fetch found for a branch pushed without -u', async () => {
    expect(await poll(sibling)).toMatchObject({ hasUpstream: false })

    git(pusher, ['push', '-q', 'origin', 'main:refs/heads/feat'])
    await gitFetch(work)

    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/feat' })
    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/feat' })
  })

  it('switches a branch that tracks origin/main to the origin/<branch> Fetch created', async () => {
    git(sibling, ['branch', '-q', '--set-upstream-to=origin/main'])
    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/main' })

    git(pusher, ['push', '-q', 'origin', 'main:refs/heads/feat'])
    await gitFetch(work)

    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/feat' })
  })

  async function pollAcrossFetch(): Promise<void> {
    const held = holdFirstOriginProbe()
    const slowPoll = poll(sibling)
    await held.probeRead.promise
    git(pusher, ['push', '-q', 'origin', 'main:refs/heads/feat'])
    await gitFetch(sibling)
    held.release.resolve()
    await slowPoll
  }

  it('does not cache the no-upstream answer of a poll that read origin during Fetch', async () => {
    await pollAcrossFetch()

    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/feat' })
  })

  it('does not cache the resolved upstream name of a poll that read origin during Fetch', async () => {
    git(sibling, ['branch', '-q', '--set-upstream-to=origin/main'])

    await pollAcrossFetch()

    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/feat' })
  })

  it('does not join a status read that predates Fetch and is still pending', async () => {
    const held = holdFirstOriginProbe()

    const slowPoll = poll(sibling)
    await held.probeRead.promise
    git(pusher, ['push', '-q', 'origin', 'main:refs/heads/feat'])
    await gitFetch(work)
    const nextPoll = poll(sibling)
    held.release.resolve()

    expect(await nextPoll).toMatchObject({ hasUpstream: true, upstreamName: 'origin/feat' })
    await slowPoll
  })
})

describe('gone upstream', () => {
  it('reports the gone upstream from status and from the upstream read alike', async () => {
    git(sibling, ['push', '-q', '-u', 'origin', 'feat'])
    git(sibling, ['push', '-q', 'origin', '--delete', 'feat'])

    const expected = {
      hasUpstream: false,
      upstreamName: 'origin/feat',
      ahead: 0,
      behind: 0,
      hasConfiguredPushTarget: true
    }
    expect(await poll(sibling)).toEqual(expected)
    expect(await getUpstreamStatus(sibling)).toEqual(expected)
  })

  it('reports a gone origin/<other> upstream again once its ref returns outside Orca', async () => {
    git(sibling, ['push', '-q', '-u', 'origin', 'feat:other'])
    git(sibling, ['push', '-q', 'origin', '--delete', 'other'])
    expect(await poll(sibling)).toMatchObject({ hasUpstream: false })

    git(sibling, ['push', '-q', 'origin', 'feat:other'])

    expect(await poll(sibling)).toEqual({
      hasUpstream: true,
      upstreamName: 'origin/other',
      ahead: 0,
      behind: 0
    })
  })

  it('does not switch a deleted fork upstream to an unrelated origin/<branch>', async () => {
    git(root, ['init', '-q', '--bare', '-b', 'main', 'fork.git'])
    git(sibling, ['remote', 'add', 'fork', join(root, 'fork.git')])
    git(sibling, ['push', '-q', 'origin', 'feat'])
    git(sibling, ['push', '-q', '-u', 'fork', 'feat'])
    git(sibling, ['push', '-q', 'fork', '--delete', 'feat'])

    const expected = {
      hasUpstream: false,
      upstreamName: 'fork/feat',
      ahead: 0,
      behind: 0,
      hasConfiguredPushTarget: true
    }
    expect(await poll(sibling)).toEqual(expected)
    expect(await getUpstreamStatus(sibling)).toEqual(expected)
  })

  it('does not pull an unrelated origin/<branch> into a branch whose fork upstream was deleted', async () => {
    git(root, ['init', '-q', '--bare', '-b', 'main', 'fork.git'])
    git(sibling, ['remote', 'add', 'fork', join(root, 'fork.git')])
    git(sibling, ['push', '-q', '-u', 'fork', 'feat'])
    git(sibling, ['push', '-q', 'fork', '--delete', 'feat'])
    git(pusher, ['checkout', '-qB', 'feat', 'main'])
    await commitFile(pusher, 'theirs.txt')
    git(pusher, ['push', '-q', 'origin', 'feat'])
    git(sibling, ['fetch', '-q', 'origin'])
    const head = git(sibling, ['rev-parse', 'HEAD'])

    await expect(gitPull(sibling)).rejects.toThrow('no such ref was fetched')

    expect(git(sibling, ['rev-parse', 'HEAD'])).toBe(head)
  })

  it.each([
    { reason: 'it tracked only a base', tracked: 'develop', pushRemote: null },
    { reason: 'it pushes to origin', tracked: 'feat', pushRemote: 'origin' }
  ])(
    'keeps origin/<branch> after the tracked branch was deleted when $reason',
    async ({ tracked, pushRemote }) => {
      git(root, ['init', '-q', '--bare', '-b', 'main', 'fork.git'])
      git(sibling, ['remote', 'add', 'fork', join(root, 'fork.git')])
      git(sibling, ['push', '-q', 'origin', 'feat'])
      git(sibling, ['push', '-q', '-u', 'fork', `feat:${tracked}`])
      if (pushRemote) {
        git(sibling, ['config', 'branch.feat.pushRemote', pushRemote])
      }
      git(sibling, ['push', '-q', 'fork', '--delete', tracked])

      const expected = { hasUpstream: true, upstreamName: 'origin/feat', ahead: 0, behind: 0 }
      expect(await poll(sibling)).toEqual(expected)
      expect(await getUpstreamStatus(sibling)).toEqual(expected)
    }
  )

  it('does not offer a linked review a push that would go to a different remote', async () => {
    git(root, ['init', '-q', '--bare', '-b', 'main', 'fork.git'])
    git(sibling, ['remote', 'add', 'fork', join(root, 'fork.git')])
    git(sibling, ['push', '-q', '-u', 'origin', 'feat'])
    git(sibling, ['config', 'branch.feat.pushRemote', 'fork'])
    git(sibling, ['push', '-q', 'origin', '--delete', 'feat'])

    const upstreamStatus = await poll(sibling)
    const runGit = (args: string[]) => gitRunner.gitExecFileAsync(args, { cwd: sibling })
    expect(await resolveConfiguredGitPushTarget(runGit)).toMatchObject({ remote: 'fork' })
    expect(
      hasUsableHostedReviewPushTarget({
        upstreamStatus,
        hasResolvableHostedReviewPushTargetLink: true,
        branchName: 'feat'
      })
    ).toBe(false)
  })
})

describe('no-upstream status cache after Pull', () => {
  it('keeps the upstream a Pull fetched for a branch pushed without -u', async () => {
    expect(await poll(sibling)).toMatchObject({ hasUpstream: false })

    git(pusher, ['push', '-q', 'origin', 'main:refs/heads/feat'])
    await gitPull(work)

    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/feat' })
  })
})

describe('repository identity memoization', () => {
  it('resolves the enclosing Git directory once across repeated status polls for branches tracking another origin branch', async () => {
    git(sibling, ['branch', '-q', '--set-upstream-to=origin/main'])
    const findSpy = vi.spyOn(resolveGitDirModule, 'findEnclosingGitDir')

    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/main' })
    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/main' })
    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/main' })
    expect(findSpy).toHaveBeenCalledTimes(1)
  })

  it('retries repository identity lookup after a null or rejected lookup', async () => {
    git(sibling, ['branch', '-q', '--set-upstream-to=origin/main'])
    const findSpy = vi
      .spyOn(resolveGitDirModule, 'findEnclosingGitDir')
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(new Error('transient fs error'))

    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/main' })
    expect(findSpy).toHaveBeenCalledTimes(1)

    await expect(resolveEffectiveUpstreamRepoKey(sibling)).rejects.toThrow('transient fs error')
    expect(findSpy).toHaveBeenCalledTimes(2)

    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/main' })
    expect(await poll(sibling)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/main' })
    expect(findSpy).toHaveBeenCalledTimes(3)
  })

  it('re-resolves repository identity on Fetch when a worktree path is reused for another repo', async () => {
    expect(await poll(sibling)).toMatchObject({ hasUpstream: false })

    const pusherB = join(root, 'pusher-b')
    const workB = join(root, 'work-b')
    const siblingB = join(root, 'sibling-b')
    git(root, ['init', '-q', '--bare', '-b', 'main', 'origin-b.git'])
    await mkdir(pusherB)
    git(pusherB, ['init', '-q', '-b', 'main'])
    git(pusherB, ['config', 'user.name', 'Orca Test'])
    git(pusherB, ['config', 'user.email', 'orca@example.invalid'])
    await commitFile(pusherB, 'base-b.txt')
    git(pusherB, ['remote', 'add', 'origin', join(root, 'origin-b.git')])
    git(pusherB, ['push', '-q', 'origin', 'main'])
    git(root, ['clone', '-q', join(root, 'origin-b.git'), 'work-b'])
    git(workB, ['config', 'user.name', 'Orca Test'])
    git(workB, ['config', 'user.email', 'orca@example.invalid'])
    git(workB, ['worktree', 'add', '-q', '-b', 'feat-b', siblingB, 'main'])
    await commitFile(siblingB, 'local-b.txt')

    expect(await poll(siblingB)).toMatchObject({ hasUpstream: false })

    git(work, ['worktree', 'remove', '--force', sibling])
    git(workB, ['worktree', 'add', '-q', '-b', 'reused', sibling, 'main'])

    git(pusherB, ['push', '-q', 'origin', 'main:refs/heads/feat-b'])
    await gitFetch(sibling)

    expect(await poll(siblingB)).toMatchObject({ hasUpstream: true, upstreamName: 'origin/feat-b' })
    expect(await resolveEffectiveUpstreamRepoKey(sibling)).toBe(
      await resolveEffectiveUpstreamRepoKey(siblingB)
    )
  })
})
