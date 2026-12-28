import { expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../../../git/command-runner/hosted-cli/glab-exec-file'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { LAZY_INTEGRATION_RPC_METHOD_GROUPS } from '../../rpc/methods/lazy-integration-rpc-method-groups'

vi.mock('../../../git/command-runner/hosted-cli/gh-exec-file', () => ({
  ghExecFileAsync: vi.fn()
}))
vi.mock('../../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

it('reads the exact fork base and SSH project through the hosted review RPC', async () => {
  const local: Repo = {
    id: 'fork',
    path: '/local/fork',
    displayName: 'Fork',
    badgeColor: '#000',
    addedAt: 0
  }
  const ssh: Repo = {
    ...local,
    id: 'remote',
    path: '/ssh-only/fork',
    executionHostId: 'ssh:lab',
    connectionId: 'lab'
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getRepos: () => [local, ssh], getProjects: () => [] })
  )
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [],
    lazyGroups: LAZY_INTEGRATION_RPC_METHOD_GROUPS
  })
  const read = (repo: string, target: unknown) =>
    dispatcher.dispatch({
      id: repo,
      authToken: '',
      method: 'hostedReview.properties',
      params: { repo, target }
    })

  const githubTarget = {
    provider: 'github',
    number: 7,
    prRepo: { host: 'github.com', owner: 'upstream', repo: 'app' }
  }
  for (const [viewerPermission, canRequestReviewers] of [
    ['TRIAGE', true],
    ['MODERATE', true],
    ['READ', false],
    [null, null],
    ['FUTURE_ROLE', null]
  ] as const) {
    vi.mocked(ghExecFileAsync).mockResolvedValueOnce({
      stdout: JSON.stringify({
        data: {
          repository: {
            viewerPermission,
            pullRequest: {
              number: 7,
              viewerCanClose: true,
              viewerCanReopen: false,
              viewerCanUpdate: false,
              viewerCanLabel: true
            }
          }
        }
      }),
      stderr: ''
    })
    await expect(read('fork', githubTarget)).resolves.toMatchObject({
      ok: true,
      result: {
        canClose: true,
        canReopen: false,
        canChangeDraft: false,
        canEditLabels: true,
        canRequestReviewers,
        allowsMultipleReviewers: true
      }
    })
  }
  expect(ghExecFileAsync).toHaveBeenCalledWith(
    expect.arrayContaining(['owner=upstream', 'repo=app', 'number=7']),
    expect.objectContaining({ host: 'github.com', cwd: '/local/fork' })
  )

  const glab = vi.mocked(glabExecFileAsync)
  glab.mockResolvedValueOnce({ stdout: 'gitlab.example:8443:\n', stderr: '' })
  glab.mockResolvedValueOnce({
    stdout:
      '{"data":{"project":{"mergeRequest":{"iid":"7","allowsMultipleReviewers":false,"userPermissions":{"updateMergeRequest":true,"adminMergeRequest":false}}}}}',
    stderr: ''
  })
  const project = {
    provider: 'gitlab',
    number: 7,
    projectRef: { host: ' GitLab.Example:8443 ', path: ' upstream/tools/app ' }
  }
  await expect(read('remote', project)).resolves.toMatchObject({
    ok: true,
    result: {
      canClose: true,
      canReopen: true,
      canChangeDraft: true,
      canEditLabels: false,
      canRequestReviewers: false,
      allowsMultipleReviewers: false
    }
  })
  expect(glabExecFileAsync).toHaveBeenCalledWith(
    [
      'api',
      '--hostname',
      'gitlab.example:8443',
      'graphql',
      '-f',
      expect.stringContaining('fullPath: "upstream/tools/app"')
    ],
    expect.objectContaining({
      idempotent: true,
      env: expect.objectContaining({ GITLAB_HOST: 'gitlab.example:8443' })
    })
  )

  glab.mockResolvedValueOnce({ stdout: '<html>Proxy sign-in</html>', stderr: '' })
  await expect(read('remote', project)).resolves.toMatchObject({
    ok: false,
    error: { message: 'Could not read access for this GitLab merge request.' }
  })
  const apiCallsBeforeRefusal = glab.mock.calls.filter((call) => call[0]?.[0] === 'api').length
  for (const host of ['--header', ' ', 'unconfigured.example', 'gitlab.example']) {
    await expect(
      read('remote', { ...project, projectRef: { ...project.projectRef, host } })
    ).resolves.toMatchObject({ ok: false })
  }
  expect(glab.mock.calls.filter((call) => call[0]?.[0] === 'api')).toHaveLength(
    apiCallsBeforeRefusal
  )
})
