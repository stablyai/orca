import { afterEach, expect, it, vi } from 'vitest'
import { removeTempDirs } from '../../../shared/testing/remove-temp-dirs.test-support'
import {
  createLinkedWorktreeFixture,
  fixtureGit,
  restoreGitConfigEnv
} from '../../github/client/lookup/tracked-upstream-worktrees.test-support'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { getIssue } from '../issues/gitlab-issue-queries'
import { _resetKnownHostsCache } from '../projects/gitlab-known-host-probe'
import { listMergeRequests } from './merge-request-list'
import { getMergeRequestForBranch } from './merge-request-lookup'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

const roots: string[] = []
const savedEnv = {
  global: process.env.GIT_CONFIG_GLOBAL,
  nosystem: process.env.GIT_CONFIG_NOSYSTEM
}

afterEach(async () => {
  restoreGitConfigEnv(savedEnv)
  _resetKnownHostsCache()
  await removeTempDirs(roots.splice(0))
})

it.each([
  ['https://mounted.invalid/gitlab/gitlab/team/app.git', 'mounted.invalid', 'gitlab'],
  ['https://root.invalid/gitlab/team/app.git', 'root.invalid', undefined],
  ['git@mounted.invalid:gitlab/team/app.git', 'mounted.invalid', undefined]
])('looks up the same GitLab project from %s', async (remote, host, subfolder) => {
  const { repoPath } = await createLinkedWorktreeFixture(roots)
  fixtureGit(repoPath, 'remote', 'set-url', 'origin', remote)
  const endpoint = 'projects/gitlab%2Fteam%2Fapp'
  const mr = {
    iid: 7,
    state: 'opened',
    title: 'Change',
    source_branch: 'feature',
    source_project_id: 123,
    target_project_id: 123,
    updated_at: '2026-01-02T03:04:05Z'
  }
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    if (args[0] === 'auth') {
      return {
        stdout: '',
        stderr: [
          'mounted.invalid',
          '  ✓ REST API Endpoint: https://mounted.invalid/gitlab/api/v4/',
          'root.invalid',
          '  ✓ REST API Endpoint: https://root.invalid/api/v4/'
        ].join('\r\n')
      }
    }
    const [path] = (args.at(-1) ?? '').split('?')
    const responses: Record<string, unknown> = {
      [endpoint]: { id: 123, path_with_namespace: 'gitlab/team/app' },
      [`${endpoint}/merge_requests`]: [mr],
      [`${endpoint}/merge_requests/7`]: mr,
      [`${endpoint}/issues/8`]: { iid: 8, state: 'opened', title: 'Issue' }
    }
    if (!(path in responses)) {
      throw new Error('glab: 404 Project Not Found (HTTP 404)')
    }
    return { stdout: JSON.stringify(responses[path]), stderr: '' }
  })

  const mergeRequest = await getMergeRequestForBranch(repoPath, 'feature')
  expect(mergeRequest).toMatchObject({ number: 7 })
  expect(mergeRequest?.projectRef).toEqual({
    host,
    path: 'gitlab/team/app',
    ...(subfolder ? { subfolder } : {})
  })
  await expect(listMergeRequests(repoPath)).resolves.toMatchObject({ items: [{ number: 7 }] })
  await expect(getIssue(repoPath, 8)).resolves.toMatchObject({ number: 8 })
})
