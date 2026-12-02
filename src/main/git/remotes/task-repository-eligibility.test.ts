import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { listWorkItems } from '../../github/client/list/list-work-items'
import { _resetGitHubHostAuthCache } from '../../github/repositories/github-enterprise-repository'
import { listIssues } from '../../gitlab/issues/gitlab-issue-queries'
import { _resetKnownHostsCache } from '../../gitlab/projects/gitlab-known-host-probe'
import { gitExecFileAsync } from '../command-runner/git-exec-file'

const ghAuth = vi.hoisted(() => ({ unavailable: false }))

vi.mock('../command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: async (args: string[]) => {
    if (args[0] === 'auth' && args[1] === 'status') {
      if (ghAuth.unavailable) {
        throw new Error('GitHub CLI unavailable')
      }
      return {
        stdout: '',
        stderr: 'Logged in to code.example.test account fixture (keyring)'
      }
    }
    throw new Error('Unexpected gh command')
  }
}))

vi.mock('../command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: async (args: string[]) => {
    if (args[0] === 'auth' && args[1] === 'status' && args.length === 2) {
      return { stdout: '', stderr: 'Logged in to gitlab.example.test:8080 as fixture' }
    }
    if (args[0] === 'api' && args[2]?.startsWith('projects/acme%2Fwidgets/issues?')) {
      return {
        stdout: JSON.stringify([{ iid: 7, title: 'Fixture issue', state: 'opened' }]),
        stderr: ''
      }
    }
    throw new Error('Unexpected glab command')
  }
}))

afterEach(() => {
  ghAuth.unavailable = false
  _resetGitHubHostAuthCache()
  _resetKnownHostsCache()
})

async function repoWithRemotes(remotes: Record<string, string>): Promise<string> {
  const repoPath = await mkdtemp(join(tmpdir(), 'orca-task-remote-'))
  onTestFinished(() => rm(repoPath, { recursive: true, force: true }))
  await gitExecFileAsync(['init', '--quiet'], { cwd: repoPath })
  for (const [name, url] of Object.entries(remotes)) {
    await gitExecFileAsync(['remote', 'add', name, url], { cwd: repoPath })
  }
  return repoPath
}

const gitLabOrigin = 'http://gitlab.example.test:8080/acme/widgets.git'
const mirror = 'http://mirror.example.test:3000/acme/widgets.git'

it('lists the GitLab source and excludes the GitHub row when an unrelated mirror is present', async () => {
  const repoPath = await repoWithRemotes({ origin: gitLabOrigin, mirror })

  await expect(listWorkItems(repoPath)).resolves.toMatchObject({
    items: [],
    sources: { issues: null, prs: null, ineligible: true }
  })
  await expect(listIssues(repoPath)).resolves.toMatchObject({
    items: [{ number: 7, title: 'Fixture issue' }],
    totalPages: 1
  })
})

it.each([
  {
    reason: 'only unknown remotes',
    origin: 'https://unknown.example.test/acme/widgets.git',
    mirror,
    authUnavailable: false
  },
  {
    reason: 'a known enterprise remote',
    origin: gitLabOrigin,
    mirror: 'https://code.example.test/acme/widgets.git',
    authUnavailable: false
  },
  {
    reason: 'a userless SSH alias that could not be expanded',
    origin: gitLabOrigin,
    mirror: 'orca-fixture-unexpanded-alias:acme/widgets.git',
    authUnavailable: false
  },
  {
    reason: 'an unreadable enterprise auth inventory',
    origin: gitLabOrigin,
    mirror,
    authUnavailable: true
  }
])('retains an unresolved GitHub row for $reason', async ({ origin, mirror, authUnavailable }) => {
  ghAuth.unavailable = authUnavailable
  const repoPath = await repoWithRemotes({ origin, mirror })

  const result = await listWorkItems(repoPath)
  expect(result.sources).toMatchObject({ issues: null, prs: null })
  expect(result.sources).not.toHaveProperty('ineligible')
})
