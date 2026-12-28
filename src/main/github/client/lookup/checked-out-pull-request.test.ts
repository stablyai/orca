import { mkdtemp, realpath } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { afterEach, expect, it, vi } from 'vitest'
import { assertValidGitPushTarget } from '#shared/git/remotes/git-push-target-validation'
import { removeTempDirs } from '#shared/testing/remove-temp-dirs.test-support'
import { hostWorktreeTarget } from '#shared/worktree/host-qualified-identity'
import { materializeWorktreePushTargetRemote } from '../../../git/remotes/worktree-push-target-materialization'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import { fixtureGit } from './tracked-upstream-worktrees.test-support'

const pulls = vi.hoisted(() => new Map<number, { owner: string; sha: string; ref?: string }>())

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async (args: string[]) => {
    const rest = (number: number) => ({
      number,
      title: `PR ${number}`,
      state: 'closed',
      html_url: `https://github.com/acme/app/pull/${number}`,
      base: { ref: 'main' },
      head: {
        ref: pulls.get(number)!.ref ?? 'feature',
        sha: pulls.get(number)!.sha,
        repo: { name: 'app', owner: { login: pulls.get(number)!.owner } }
      }
    })
    if (args[1].startsWith('repos/gone/')) {
      throw Object.assign(new Error('gh failed'), { stderr: 'gh: Not Found (HTTP 404)' })
    }
    const [, owner] = /pulls\?head=(\w+)%3Afeature&/.exec(args[1]) ?? []
    const [, number] = /pulls\/(\d+)$/.exec(args[1]) ?? []
    if (!owner && !number) {
      throw new Error('unavailable')
    }
    const body = number
      ? rest(Number(number))
      : [...pulls].filter(([, pull]) => pull.owner === owner && !pull.ref).map(([key]) => rest(key))
    return { stdout: `HTTP/2.0 200 OK\r\n\r\n${JSON.stringify(body)}`, stderr: '' }
  }
}))

import { getPRForBranchOutcome } from './pr-for-branch-outcome'
import { sanitizeRemoteName } from './pull-request-push-target'

const repoPrefix =
  'distributed-workflow-orchestration-platform-for-multi-region-cloud-native-applications'
const boundedRemoteName =
  'pr-platform-team-distributed-workflow-orchestration-platform-for-multi-region-cloud-24487a35e615'

it('keeps fork push targets valid and distinct even with a remote conflict suffix', () => {
  const remoteName = sanitizeRemoteName('platform-team', `${repoPrefix}-testing`)
  assertValidGitPushTarget({ remoteName, branchName: 'feature' })
  assertValidGitPushTarget({ remoteName: `${remoteName}-99`, branchName: 'feature' })
  expect(remoteName).toBe(boundedRemoteName)
  expect(sanitizeRemoteName('platform-team', `${repoPrefix}-benchmarks`)).toBe(
    'pr-platform-team-distributed-workflow-orchestration-platform-for-multi-region-cloud-ea9947a2ee0a'
  )

  expect(sanitizeRemoteName('Acme', 'Web_App.v2')).toBe('pr-acme-web_app.v2')
  const repo = 'a'.repeat(89)
  expect(sanitizeRemoteName('acme', repo)).toBe(`pr-acme-${repo}`)
  const overLimit = sanitizeRemoteName('acme', `${repo}b`)
  assertValidGitPushTarget({ remoteName: `${overLimit}-99`, branchName: 'feature' })
})

const roots: string[] = []
afterEach(() => removeTempDirs(roots.splice(0)))

/** `feature` records pull request 7, a fork's branch that also happens to be named `feature`. */
async function checkOutForkPR() {
  const repo = await realpath(await mkdtemp(join(tmpdir(), 'orca-checked-out-pr-')))
  roots.push(repo)
  const git = (...args: string[]) => fixtureGit(repo, ...args)
  const commit = (message: string) => {
    git('commit', '--quiet', '--allow-empty', '-m', message)
    return git('rev-parse', 'HEAD')
  }
  git('init', '--quiet')
  git('symbolic-ref', 'HEAD', 'refs/heads/main')
  git('config', 'user.name', 'Test')
  git('config', 'user.email', 'test@example.com')
  git('config', 'commit.gpgsign', 'false')
  git('config', 'core.hooksPath', join(repo, 'no-hooks'))
  git('remote', 'add', 'origin', 'https://github.com/acme/app.git')
  const base = commit('base')
  git('update-ref', 'refs/remotes/origin/main', base)
  git('switch', '--quiet', '-c', 'feature')
  git('config', 'branch.feature.remote', 'origin')
  git('config', 'branch.feature.pushRemote', 'origin')
  git('config', 'branch.feature.merge', 'refs/pull/7/head')
  const forkHead = commit('fork work')
  pulls.clear()
  pulls.set(7, { owner: 'contributor', sha: forkHead })
  return { repo, git, commit, base, forkHead }
}

it('recovers and persists a legacy oversized fork remote when materializing the push target', async () => {
  const { repo, git } = await checkOutForkPR()
  const remoteUrl = `https://github.com/platform-team/${repoPrefix}-testing.git`
  git('config', `url.${pathToFileURL(repo).href}.insteadOf`, remoteUrl)
  const worktree = hostWorktreeTarget({ id: `app::${repo}`, hostId: 'local' })
  const pushTarget = {
    remoteName: `pr-platform-team-${repoPrefix}-testing`,
    branchName: 'feature',
    remoteUrl
  }
  let meta = mergeWorktreeMetaForWrite(undefined, { pushTarget })
  const prepared = await materializeWorktreePushTargetRemote(
    repo,
    pushTarget,
    {
      getAllWorktreeMeta: () => ({ [worktree.id]: meta }),
      setWorktreeMeta: (_, patch) => {
        meta = mergeWorktreeMetaForWrite(meta, patch)
        return meta
      }
    },
    undefined,
    {},
    worktree
  )
  expect(prepared).toEqual({
    remoteName: boundedRemoteName,
    branchName: 'feature',
    remoteUrl,
    remoteCreated: true
  })
  expect(meta.pushTarget).toEqual(prepared)
  expect(git('rev-parse', '--symbolic-full-name', '@{upstream}')).toBe(
    `refs/remotes/${boundedRemoteName}/feature`
  )
})

const shown = async (repo: string, fallback: number | null = null) => {
  const outcome = await getPRForBranchOutcome(repo, 'feature', null, null, fallback)
  return outcome.kind === 'found' ? outcome.pr.number : outcome
}

it('shows the checked-out fork PR, not an unrelated PR from a same-named origin branch', async () => {
  const { repo, git, commit, base, forkHead } = await checkOutForkPR()
  git('switch', '--quiet', '--detach', base)
  pulls.set(8, { owner: 'acme', sha: commit('unrelated origin work') })
  git('switch', '--quiet', 'feature')
  expect(await shown(repo)).toBe(7)

  commit('local work')
  // Origin's PR can also sit underneath the fork's, so holding its commits is not enough.
  pulls.set(8, { owner: 'acme', sha: forkHead })
  pulls.set(7, { owner: 'contributor', sha: commit('more fork work') })
  commit('more local work')
  expect(await shown(repo)).toBe(7)
})

it('shows the origin PR once the fork commits are published there', async () => {
  const { repo, forkHead } = await checkOutForkPR()
  pulls.set(8, { owner: 'acme', sha: forkHead })
  expect(await shown(repo)).toBe(8)
})

it('does not go back to the fork PR when the origin PR moves ahead of the branch', async () => {
  const { repo, git, commit } = await checkOutForkPR()
  git('update-ref', 'refs/remotes/origin/feature', commit('maintainer fix'))
  pulls.set(8, { owner: 'acme', sha: 'b'.repeat(40) })
  expect(await shown(repo)).toMatchObject({ kind: 'no-pr' })
  expect(await shown(repo, 7)).toMatchObject({ kind: 'no-pr' })
})

it.each(['another PR', 'main with the PR merged in'])(
  'refuses the recorded number, remembered or not, once the branch is reset to %s',
  async (target) => {
    const { repo, git, commit, base, forkHead } = await checkOutForkPR()
    if (target === 'another PR') {
      git('reset', '--quiet', '--hard', base)
      commit('another PR')
    } else {
      git('update-ref', 'refs/remotes/origin/main', commit('landed on main'))
    }
    expect(git('rev-parse', 'HEAD')).not.toBe(forkHead)
    const refused = {
      kind: 'no-pr',
      rejectedPRUrls: ['https://github.com/acme/app/pull/7']
    }
    expect(await shown(repo)).toMatchObject(refused)
    expect(await shown(repo, 7)).toMatchObject(refused)
  }
)

it('reads origin past a deleted upstream, without trusting a remembered number there', async () => {
  const { repo, git, forkHead } = await checkOutForkPR()
  git('config', '--unset', 'branch.feature.merge')
  git('remote', 'add', 'upstream', 'https://github.com/gone/app.git')
  pulls.set(8, { owner: 'acme', sha: forkHead })
  expect(await shown(repo)).toBe(8)
  const unreadable = { kind: 'upstream-error', errorType: 'repo_unavailable' }
  expect(await shown(repo, 9)).toMatchObject(unreadable)

  pulls.clear()
  pulls.set(9, { owner: 'acme', sha: forkHead, ref: 'other' })
  expect(await shown(repo, 9)).toMatchObject(unreadable)
})
