import { expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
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
  const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [local, ssh] }))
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

  vi.mocked(ghExecFileAsync).mockResolvedValueOnce({
    stdout:
      '{"data":{"repository":{"viewerPermission":"TRIAGE","pullRequest":{"number":7,"viewerCanClose":true,"viewerCanReopen":false,"viewerCanUpdate":false,"viewerCanLabel":true}}}}',
    stderr: ''
  })
  await expect(
    read('fork', {
      provider: 'github',
      number: 7,
      prRepo: { host: 'github.com', owner: 'upstream', repo: 'app' }
    })
  ).resolves.toMatchObject({
    ok: true,
    result: {
      canClose: true,
      canReopen: false,
      canChangeDraft: false,
      canEditLabels: true,
      canRequestReviewers: false,
      allowsMultipleReviewers: true
    }
  })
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
    { idempotent: true }
  )

  glab.mockResolvedValueOnce({ stdout: '<html>Proxy sign-in</html>', stderr: '' })
  await expect(read('remote', project)).resolves.toMatchObject({
    ok: false,
    error: { message: 'Could not read access for this GitLab merge request.' }
  })
  for (const host of ['--header', ' ', 'unconfigured.example', 'gitlab.example']) {
    await expect(
      read('remote', { ...project, projectRef: { ...project.projectRef, host } })
    ).resolves.toMatchObject({ ok: false })
  }
  expect(glab).toHaveBeenCalledTimes(3)
})

it('returns colored labels for the exact pull request and its repository through the RPC', async () => {
  const repo: Repo = {
    id: 'fork',
    path: '/local/fork',
    displayName: 'Fork',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [repo] }))
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [],
    lazyGroups: LAZY_INTEGRATION_RPC_METHOD_GROUPS
  })
  const target = {
    provider: 'github',
    number: 7,
    prRepo: { host: 'github.com', owner: 'upstream', repo: 'app' }
  }
  const call = (method: string) =>
    dispatcher.dispatch({ id: method, authToken: '', method, params: { repo: 'fork', target } })
  const access = (labels: string) => ({
    stdout: `{"data":{"repository":{"viewerPermission":"WRITE","pullRequest":{"number":7,"viewerCanClose":true,"viewerCanReopen":true,"viewerCanUpdate":true,"viewerCanLabel":true,"labels":${labels}}}}}`,
    stderr: ''
  })
  const gh = vi.mocked(ghExecFileAsync)
  gh.mockResolvedValueOnce(
    access('{"nodes":[{"name":"a,b","color":"d73a4a"}],"pageInfo":{"hasNextPage":false}}')
  )
  await expect(call('hostedReview.properties')).resolves.toMatchObject({
    ok: true,
    result: { labels: [{ name: 'a,b', color: 'd73a4a' }] }
  })
  // A label list longer than one page is left out instead of shown incomplete.
  gh.mockResolvedValueOnce(access('{"nodes":[],"pageInfo":{"hasNextPage":true}}'))
  const partial = await call('hostedReview.properties')
  expect(partial).toMatchObject({ ok: true })
  expect(Reflect.get(Reflect.get(partial, 'result'), 'labels')).toBeUndefined()

  gh.mockResolvedValueOnce({
    stdout: '{"name":"bug","color":"d73a4a"}\n{"name":"say \\"hi\\"","color":""}\n',
    stderr: ''
  })
  await expect(call('hostedReview.labelCandidates')).resolves.toMatchObject({
    ok: true,
    result: [
      { name: 'bug', color: 'd73a4a' },
      { name: 'say "hi"', color: '' }
    ]
  })
  expect(gh).toHaveBeenLastCalledWith(
    expect.arrayContaining(['--paginate', 'repos/upstream/app/labels?per_page=100']),
    expect.objectContaining({ host: 'github.com' })
  )
  gh.mockRejectedValueOnce(new Error('HTTP 502'))
  await expect(call('hostedReview.labelCandidates')).resolves.toMatchObject({ ok: false })
})

it('reads GitLab label choices from the exact project host even for a local checkout', async () => {
  const repo: Repo = {
    id: 'local',
    path: '/local/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [repo] }))
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [],
    lazyGroups: LAZY_INTEGRATION_RPC_METHOD_GROUPS
  })
  const glab = vi.mocked(glabExecFileAsync)
  glab.mockReset()
  glab.mockResolvedValueOnce({ stdout: 'gitlab.example:8443:\n', stderr: '' })
  glab.mockResolvedValueOnce({
    stdout:
      'HTTP/1.1 200 OK\r\nX-Next-Page: \r\n\r\n[{"name":"priority::high","color":"#cc0000"},{"name":"bug","color":"#d9534f"}]',
    stderr: ''
  })
  await expect(
    dispatcher.dispatch({
      id: 'labels',
      authToken: '',
      method: 'hostedReview.labelCandidates',
      params: {
        repo: 'local',
        target: {
          provider: 'gitlab',
          number: 7,
          projectRef: { host: 'gitlab.example:8443', path: 'team/app' }
        }
      }
    })
  ).resolves.toMatchObject({
    ok: true,
    result: [
      { name: 'priority::high', color: '#cc0000' },
      { name: 'bug', color: '#d9534f' }
    ]
  })
  expect(glab).toHaveBeenLastCalledWith(
    expect.arrayContaining(['api', '-i', '--hostname', 'gitlab.example:8443']),
    expect.anything()
  )
})

it('reads one reviewer snapshot and lists teams only when the viewer may', async () => {
  const repo: Repo = {
    id: 'fork',
    path: '/local/fork',
    displayName: 'Fork',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [repo] }))
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [],
    lazyGroups: LAZY_INTEGRATION_RPC_METHOD_GROUPS
  })
  const target = {
    provider: 'github',
    number: 7,
    prRepo: { host: 'github.com', owner: 'acme', repo: 'app' }
  }
  const call = (method: string) =>
    dispatcher.dispatch({ id: method, authToken: '', method, params: { repo: 'fork', target } })
  const gh = vi.mocked(ghExecFileAsync)
  gh.mockReset()
  gh.mockResolvedValueOnce({
    stdout: JSON.stringify({
      data: {
        repository: {
          viewerPermission: 'WRITE',
          pullRequest: {
            number: 7,
            viewerCanClose: true,
            viewerCanReopen: true,
            viewerCanUpdate: true,
            viewerCanLabel: true,
            author: { login: 'dev' },
            reviewRequests: {
              nodes: [
                { requestedReviewer: { __typename: 'User', login: 'Maya', avatarUrl: 'a' } },
                {
                  requestedReviewer: { __typename: 'Team', slug: 'web', combinedSlug: 'acme/web' }
                },
                // Null nodes and reviewer kinds added later are skipped, not fatal.
                null,
                { requestedReviewer: { __typename: 'FutureReviewer' } }
              ],
              pageInfo: { hasNextPage: false }
            },
            latestReviews: {
              nodes: [
                { state: 'CHANGES_REQUESTED', author: { login: 'maya', avatarUrl: 'a' } },
                { state: 'APPROVED', author: { login: 'li', avatarUrl: 'b' } },
                { state: 'DISMISSED', author: { login: 'sam', avatarUrl: 'c' } },
                null
              ],
              pageInfo: { hasNextPage: false }
            }
          }
        }
      }
    }),
    stderr: ''
  })
  await expect(call('hostedReview.properties')).resolves.toMatchObject({
    ok: true,
    result: {
      author: 'dev',
      reviewers: [
        { kind: 'user', login: 'Maya', requested: true, state: 'CHANGES_REQUESTED' },
        { kind: 'team', slug: 'web', combinedSlug: 'acme/web', requested: true },
        { kind: 'user', login: 'li', requested: false, state: 'APPROVED' },
        { kind: 'user', login: 'sam', requested: false, state: 'DISMISSED' }
      ]
    }
  })
  gh.mockResolvedValueOnce({ stdout: '{"login":"maya","avatar_url":"a"}\n', stderr: '' })
  gh.mockResolvedValueOnce({ stdout: '{"slug":"web"}\n{"slug":"web"}\n', stderr: '' })
  await expect(call('hostedReview.reviewerCandidates')).resolves.toMatchObject({
    ok: true,
    result: { users: [{ login: 'maya' }], teams: [{ slug: 'web', combinedSlug: 'acme/web' }] }
  })
  // Both reads share one deadline signal that also stops retries after the client gives up.
  const [, assignees] = gh.mock.calls.at(-2) ?? []
  const [, teamsCall] = gh.mock.calls.at(-1) ?? []
  expect(assignees?.signal).toBeInstanceOf(AbortSignal)
  expect(assignees?.signal).toBe(teamsCall?.signal)
  expect(assignees?.timeout).toBeLessThanOrEqual(25_000)
  gh.mockResolvedValueOnce({ stdout: '{"login":"maya","avatar_url":"a"}\n', stderr: '' })
  gh.mockRejectedValueOnce(new Error('HTTP 403: Must have admin rights to Repository.'))
  await expect(call('hostedReview.reviewerCandidates')).resolves.toMatchObject({
    ok: true,
    result: { users: [{ login: 'maya' }], teams: null }
  })
})

it('keeps GitLab reviewer ids and the single-reviewer rule in the snapshot', async () => {
  const repo: Repo = {
    id: 'local',
    path: '/local/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(partialRuntimeStore({ getRepos: () => [repo] }))
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [],
    lazyGroups: LAZY_INTEGRATION_RPC_METHOD_GROUPS
  })
  const glab = vi.mocked(glabExecFileAsync)
  glab.mockReset()
  const mr = (gid: string) =>
    JSON.stringify({
      data: {
        project: {
          mergeRequest: {
            iid: '7',
            allowsMultipleReviewers: false,
            userPermissions: { updateMergeRequest: true, adminMergeRequest: true },
            author: { username: 'dev' },
            reviewers: {
              nodes: [
                {
                  id: gid,
                  username: 'maya',
                  avatarUrl: null,
                  mergeRequestInteraction: { reviewState: 'APPROVED' }
                }
              ],
              pageInfo: { hasNextPage: false }
            }
          }
        }
      }
    })
  const read = () =>
    dispatcher.dispatch({
      id: 'mr',
      authToken: '',
      method: 'hostedReview.properties',
      params: {
        repo: 'local',
        target: {
          provider: 'gitlab',
          number: 7,
          projectRef: { host: 'gitlab.example:8443', path: 'team/app' }
        }
      }
    })
  glab.mockResolvedValueOnce({ stdout: mr('gid://gitlab/User/42'), stderr: '' })
  await expect(read()).resolves.toMatchObject({
    ok: true,
    result: {
      allowsMultipleReviewers: false,
      reviewers: [{ kind: 'user', login: 'maya', id: 42, state: 'APPROVED' }]
    }
  })
  // An id GitLab can't take back in a write leaves the snapshot out rather than incomplete.
  glab.mockResolvedValueOnce({ stdout: mr('gid://gitlab/Bot/x'), stderr: '' })
  const partial = await read()
  expect(Reflect.get(Reflect.get(partial, 'result'), 'reviewers')).toBeUndefined()
})
