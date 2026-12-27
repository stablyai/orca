import { execFileSync } from 'node:child_process'
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as gitRunner from '../../command-runner/git-exec-file'
import { gitFetch, gitPull, gitPush } from '../../remotes/remote'
import { addWorktree } from '../../worktrees/creation/worktree-add'
import { getStatus } from '../status/status-read'
import { hasUsableHostedReviewPushTarget } from '../../../../shared/source-control/hosted-review/hosted-review-push-target'
import { getUpstreamStatus } from './upstream'
import { clearEffectiveUpstreamStatusCaches } from './effective-upstream-status-cache'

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
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllEnvs()
  await rm(root, { recursive: true, force: true })
})

describe('no-upstream status cache after Fetch', () => {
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

  it('stops offering a linked review Push once a push setting changed outside Orca', async () => {
    git(root, ['init', '-q', '--bare', '-b', 'main', 'fork.git'])
    git(sibling, ['remote', 'add', 'fork', join(root, 'fork.git')])
    git(sibling, ['push', '-q', '-u', 'origin', 'feat'])
    git(sibling, ['push', '-q', 'origin', '--delete', 'feat'])
    // Config stamps are only reused once the file's timestamps have settled.
    vi.useFakeTimers({ shouldAdvanceTime: true })
    vi.setSystemTime(vi.getRealSystemTime() + 5_000)
    const canPushLinkedReview = async () =>
      hasUsableHostedReviewPushTarget({
        upstreamStatus: await poll(sibling),
        hasResolvableHostedReviewPushTargetLink: true,
        branchName: 'feat'
      })
    expect(await canPushLinkedReview()).toBe(true)

    git(sibling, ['config', 'branch.feat.pushRemote', 'fork'])

    expect(await canPushLinkedReview()).toBe(false)
  })
})

describe('tracked branch deleted on another remote', () => {
  beforeEach(() => {
    git(root, ['init', '-q', '--bare', '-b', 'main', 'fork.git'])
    git(sibling, ['remote', 'add', 'fork', join(root, 'fork.git')])
  })

  it('does not follow or pull an unrelated origin/<branch>', async () => {
    git(sibling, ['push', '-q', '-u', 'fork', 'feat'])
    git(sibling, ['push', '-q', 'fork', '--delete', 'feat'])
    git(pusher, ['checkout', '-qb', 'feat'])
    await commitFile(pusher, 'theirs.txt')
    git(pusher, ['push', '-q', 'origin', 'feat'])
    git(sibling, ['fetch', '-q', 'origin'])
    const head = git(sibling, ['rev-parse', 'HEAD'])

    const expected = {
      hasUpstream: false,
      upstreamName: 'fork/feat',
      ahead: 0,
      behind: 0,
      hasConfiguredPushTarget: true
    }
    expect(await poll(sibling)).toEqual(expected)
    expect(await getUpstreamStatus(sibling)).toEqual(expected)
    await expect(gitPull(sibling)).rejects.toThrow('no such ref was fetched')

    expect(git(sibling, ['rev-parse', 'HEAD'])).toBe(head)
  })
})

it('tells a renamed branch from others that track the same pushed branch', async () => {
  const tracked = { hasUpstream: true, upstreamName: 'origin/feat', ahead: 0, behind: 0 }
  git(sibling, ['push', '-q', '-u', 'origin', 'feat'])
  git(sibling, ['branch', '-m', 'renamed'])
  const formerBranchTip = git(sibling, ['rev-parse', 'HEAD'])
  for (const read of ['resolved', 'cached']) {
    expect(await poll(sibling), read).toEqual({ ...tracked, formerBranchTip })
  }

  git(work, ['switch', '-q', '-c', 'child', '--track', 'origin/feat'])
  expect(await poll(work), 'child').toEqual(tracked)
  expect(await poll(sibling), 'second tracker, cached').toEqual(tracked)
  git(work, ['branch', '--unset-upstream'])

  const formerName = { remoteName: 'origin', branchName: 'feat', formerBranchTip }
  git(sibling, ['commit', '-q', '--amend', '-m', 'amended'])
  expect(await getUpstreamStatus(sibling, undefined, { divergedProbeMode: 'fast' })).toMatchObject({
    ahead: 1,
    behind: 1,
    formerBranchTip
  })
  await gitPush(sibling, false, formerName, { forceWithLease: true })
  const pushed = git(sibling, ['rev-parse', 'HEAD'])
  expect(git(pusher, ['ls-remote', 'origin', 'feat'])).toContain(pushed)
  expect(git(pusher, ['ls-remote', 'origin', 'renamed'])).toBe('')

  git(work, ['branch', '-c', 'renamed', 'copy'])
  git(work, ['switch', '-q', 'copy'])
  expect(await poll(work), 'copy').toEqual(tracked)
  git(work, ['branch', '-m', 'renamed-copy'])
  expect(await poll(work), 'renamed copy').toEqual(tracked)
  git(work, ['branch', '--unset-upstream'])

  expect(await poll(sibling)).toEqual({ ...tracked, formerBranchTip: pushed })
  git(work, ['branch', '--no-track', 'feat', 'origin/feat'])
  expect(await poll(sibling), 'old name back, cached').toEqual(tracked)
  clearEffectiveUpstreamStatusCaches()
  expect(await poll(sibling), 'old name back, resolved').toEqual(tracked)

  git(work, ['branch', '-q', '-u', 'origin/feat', 'feat'])
  git(work, ['branch', '-m', 'feat', 'feat-v2'])
  expect(await poll(sibling), 'backup').toEqual(tracked)
  await commitFile(sibling, 'later.txt')
  await expect(gitPush(sibling, false, formerName, { forceWithLease: true })).rejects.toThrow(
    'Refusing to push'
  )
  expect(git(pusher, ['ls-remote', 'origin', 'feat'])).toContain(pushed)

  const mainOid = git(pusher, ['rev-parse', 'main'])
  for (const name of ['shared', 'by-ref', 'by-commit']) {
    git(pusher, ['push', '-q', 'origin', `main:refs/heads/${name}`])
  }
  git(work, ['fetch', '-q'])
  git(work, ['switch', '-q', 'shared'])
  // Orca creates both from a commit id: a picked remote branch, and the head commit of a PR.
  const byRef = join(root, 'by-ref')
  await addWorktree(work, byRef, 'by-ref', 'origin/by-ref')
  const byCommit = join(root, 'by-commit')
  await addWorktree(work, byCommit, 'by-commit', mainOid)
  git(byCommit, ['branch', '-q', '-u', 'origin/by-commit'])
  for (const [cwd, name] of [
    [work, 'shared'],
    [byRef, 'by-ref'],
    [byCommit, 'by-commit']
  ]) {
    git(cwd, ['branch', '-m', `${name}-mine`])
    expect(await poll(cwd), name).toEqual({ ...tracked, upstreamName: `origin/${name}` })
    await commitFile(cwd, 'mine.txt')
    await expect(gitPush(cwd, false, { ...formerName, branchName: name })).rejects.toThrow(
      'Refusing to push'
    )
    expect(git(pusher, ['ls-remote', 'origin', name]), name).toContain(mainOid)
  }

  const own = join(root, 'own')
  await addWorktree(work, own, 'own', 'origin/main')
  git(own, ['push', '-q', '-u', 'origin', 'own'])
  git(own, ['branch', '-m', 'own-renamed'])
  expect(await poll(own), 'own').toMatchObject({
    upstreamName: 'origin/own',
    formerBranchTip: git(own, ['rev-parse', 'HEAD'])
  })
})

it('pushes to a former name only where git would, and over the remote tip that was shown', async () => {
  git(sibling, ['push', '-q', '-u', 'origin', 'feat'])
  git(sibling, ['branch', '-m', 'renamed'])
  const formerBranchTip = git(sibling, ['rev-parse', 'HEAD'])
  const formerName = { remoteName: 'origin', branchName: 'feat', formerBranchTip }
  git(sibling, ['commit', '-q', '--amend', '-m', 'amended'])
  git(work, ['remote', 'add', 'fork', join(root, 'fork.git')])

  for (const [key, ...values] of [
    ['branch.renamed.pushRemote', 'fork'],
    ['remote.pushDefault', 'fork'],
    ['remote.origin.push', 'refs/heads/renamed:refs/heads/other'],
    ['remote.origin.push', 'HEAD:refs/heads/other'],
    ['remote.origin.push', 'refs/heads/renamed:refs/heads/feat', 'HEAD:refs/heads/other']
  ]) {
    expect(await poll(sibling), key).toMatchObject({ formerBranchTip })
    values.forEach((value) => git(work, ['config', '--add', key, value]))
    expect(await poll(sibling), `${key}, cached`).not.toHaveProperty('formerBranchTip')
    await expect(
      gitPush(sibling, false, formerName, { forceWithLease: true }),
      key
    ).rejects.toThrow('Refusing to push')
    git(work, ['config', '--unset-all', key])
    clearEffectiveUpstreamStatusCaches()
  }
  expect(git(pusher, ['ls-remote', 'origin', 'feat'])).toContain(formerBranchTip)

  git(pusher, ['fetch', '-q'])
  git(pusher, ['switch', '-q', 'feat'])
  await commitFile(pusher, 'theirs.txt')
  git(pusher, ['push', '-q', 'origin', 'feat'])
  const runGit = gitRunner.gitExecFileAsync
  vi.spyOn(gitRunner, 'gitExecFileAsync').mockImplementation(async (args, options) => {
    const result = await runGit(args, options)
    if (args[0] === 'rev-list') {
      git(sibling, ['fetch', '-q'])
    }
    return result
  })
  expect(await poll(sibling), 'fetch lands during the comparison').toMatchObject({
    behind: 1,
    formerBranchTip
  })
  expect(git(sibling, ['rev-parse', 'origin/feat'])).not.toBe(formerBranchTip)
  await expect(gitPush(sibling, false, formerName, { forceWithLease: true })).rejects.toThrow()
  const theirs = git(pusher, ['rev-parse', 'HEAD'])
  expect(git(pusher, ['ls-remote', 'origin', 'feat'])).toContain(theirs)
  await gitPush(
    sibling,
    false,
    { ...formerName, formerBranchTip: theirs },
    { forceWithLease: true }
  )
  expect(git(pusher, ['ls-remote', 'origin', 'feat'])).toContain(
    git(sibling, ['rev-parse', 'HEAD'])
  )
})
