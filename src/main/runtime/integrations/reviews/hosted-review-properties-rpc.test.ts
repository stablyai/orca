import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Repo } from '#shared/repository/repo-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../../../git/command-runner/hosted-cli/glab-exec-file'
import { updateMRReviewers } from '../../../gitlab/merge-requests/merge-request-review-mutations'
import { _resetKnownHostsCache } from '../../../gitlab/projects/gitlab-known-host-probe'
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

const originalGitLabHost = process.env.GITLAB_HOST

beforeEach(() => {
  _resetKnownHostsCache()
  delete process.env.GITLAB_HOST
})

afterEach(() => {
  if (originalGitLabHost === undefined) {
    delete process.env.GITLAB_HOST
  } else {
    process.env.GITLAB_HOST = originalGitLabHost
  }
  _resetKnownHostsCache()
})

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

it('returns colored labels for the exact pull request and its repository through the RPC', async () => {
  const repo: Repo = {
    id: 'fork',
    path: '/local/fork',
    displayName: 'Fork',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getRepos: () => [repo], getProjects: () => [] })
  )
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
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getRepos: () => [repo], getProjects: () => [] })
  )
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
    expect.objectContaining({
      env: expect.objectContaining({ GITLAB_HOST: 'gitlab.example:8443' })
    })
  )

  // Configured web origin maps to its glab host key, while an env-only host keeps its port.
  _resetKnownHostsCache()
  glab.mockReset()
  glab.mockResolvedValueOnce({
    stdout: [
      'plain.example',
      '  ✓ Logged in to plain.example as alice (keyring)',
      '  ✓ REST API Endpoint: http://plain.example:8080/api/v4/'
    ].join('\n'),
    stderr: ''
  })
  glab.mockResolvedValueOnce({
    stdout: 'HTTP/1.1 200 OK\r\nX-Next-Page: \r\n\r\n[{"name":"ops","color":null}]',
    stderr: ''
  })
  await expect(
    dispatcher.dispatch({
      id: 'web-origin',
      authToken: '',
      method: 'hostedReview.labelCandidates',
      params: {
        repo: 'local',
        target: {
          provider: 'gitlab',
          number: 7,
          projectRef: { host: 'plain.example:8080', path: 'team/app' }
        }
      }
    })
  ).resolves.toMatchObject({ ok: true, result: [{ name: 'ops', color: '' }] })
  expect(glab).toHaveBeenLastCalledWith(
    expect.arrayContaining(['api', '-i', '--hostname', 'plain.example']),
    expect.objectContaining({
      env: expect.objectContaining({ GITLAB_HOST: 'plain.example' })
    })
  )

  process.env.GITLAB_HOST = 'https://env-only.example:8443'
  glab.mockResolvedValueOnce({
    stdout: 'HTTP/1.1 200 OK\r\nX-Next-Page: \r\n\r\n[{"name":"env-label"}]',
    stderr: ''
  })
  await expect(
    dispatcher.dispatch({
      id: 'env-only',
      authToken: '',
      method: 'hostedReview.labelCandidates',
      params: {
        repo: 'local',
        target: {
          provider: 'gitlab',
          number: 7,
          projectRef: { host: 'env-only.example:8443', path: 'team/app' }
        }
      }
    })
  ).resolves.toMatchObject({ ok: true, result: [{ name: 'env-label', color: '' }] })
  expect(glab).toHaveBeenLastCalledWith(
    expect.arrayContaining(['api', '-i', '--hostname', 'env-only.example:8443']),
    expect.objectContaining({
      env: expect.objectContaining({ GITLAB_HOST: 'env-only.example:8443' })
    })
  )
})

it('rejects malformed GitLab candidate rows instead of returning a partial or ill-typed list', async () => {
  const repo: Repo = {
    id: 'local',
    path: '/local/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getRepos: () => [repo], getProjects: () => [] })
  )
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [],
    lazyGroups: LAZY_INTEGRATION_RPC_METHOD_GROUPS
  })
  const glab = vi.mocked(glabExecFileAsync)
  glab.mockReset()
  glab.mockResolvedValueOnce({ stdout: 'gitlab.example:8443:\n', stderr: '' })

  const readCandidates = (id: string) =>
    dispatcher.dispatch({
      id,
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

  for (const [id, payload] of [
    ['null-and-missing-name', '[{"name":"bug","color":"#abc123"},null,{"id":2}]'],
    ['non-string-name-and-color', '[{"name":42,"color":false}]'],
    ['non-string-color', '[{"name":"bug","color":false}]']
  ] as const) {
    glab.mockResolvedValueOnce({
      stdout: `HTTP/1.1 200 OK\r\nX-Next-Page: \r\n\r\n${payload}`,
      stderr: ''
    })
    await expect(readCandidates(id)).resolves.toMatchObject({
      ok: false,
      error: { message: 'Could not read the GitLab project labels.' }
    })
  }
})

it('bounds sequential GitLab candidate pages and scales candidate CLI processes linearly at N and 10N', async () => {
  const repo: Repo = {
    id: 'local',
    path: '/local/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getRepos: () => [repo], getProjects: () => [] })
  )
  const dispatcher = new RpcDispatcher({
    runtime,
    methods: [],
    lazyGroups: LAZY_INTEGRATION_RPC_METHOD_GROUPS
  })
  const glab = vi.mocked(glabExecFileAsync)
  const gh = vi.mocked(ghExecFileAsync)
  glab.mockReset()
  gh.mockReset()

  const readGitLab = (id: string) =>
    dispatcher.dispatch({
      id,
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

  let totalPages = Number.POSITIVE_INFINITY
  glab.mockImplementation(async (args) => {
    if (args[0] === 'auth') {
      return { stdout: 'gitlab.example:8443:\n', stderr: '' }
    }
    const pageMatch = args.at(-1)?.match(/[?&]page=(\d+)/)
    const page = Number(pageMatch?.[1] ?? '1')
    const nextPage = page < totalPages ? String(page + 1) : ''
    return {
      stdout: `HTTP/1.1 200 OK\r\nX-Next-Page: ${nextPage}\r\n\r\n[{"name":"label-${page}","color":"#111111"}]`,
      stderr: ''
    }
  })

  // Unbounded sequential X-Next-Page headers stop at 20 pages and fail instead of returning a prefix.
  await expect(readGitLab('unbounded')).resolves.toMatchObject({
    ok: false,
    error: { message: 'GitLab list exceeded 20 pages' }
  })
  const apiCalls = () => glab.mock.calls.filter(([args]) => args[0] === 'api').length
  expect(apiCalls()).toBe(20)

  // Exactly 20 pages ending with an empty X-Next-Page header succeeds.
  const beforeTwenty = apiCalls()
  totalPages = 20
  const twentyPageReply = await readGitLab('twenty-pages')
  expect(twentyPageReply).toMatchObject({ ok: true })
  expect(Reflect.get(twentyPageReply, 'result')).toHaveLength(20)
  expect(apiCalls() - beforeTwenty).toBe(20)

  // N = 1 page vs 10N = 10 pages scales linearly (1 vs 10 CLI processes) with zero extra auth probes.
  const authCallsAfterWarm = glab.mock.calls.filter(([args]) => args[0] === 'auth').length
  const beforeOne = apiCalls()
  totalPages = 1
  await expect(readGitLab('one-page')).resolves.toMatchObject({
    ok: true,
    result: [{ name: 'label-1', color: '#111111' }]
  })
  const onePageCalls = apiCalls() - beforeOne

  const beforeTen = apiCalls()
  totalPages = 10
  const tenPageReply = await readGitLab('ten-pages')
  expect(tenPageReply).toMatchObject({ ok: true })
  expect(Reflect.get(tenPageReply, 'result')).toHaveLength(10)
  const tenPageCalls = apiCalls() - beforeTen

  expect(onePageCalls).toBe(1)
  expect(tenPageCalls).toBe(10)
  expect(glab.mock.calls.filter(([args]) => args[0] === 'auth')).toHaveLength(authCallsAfterWarm)

  // GitHub candidate reads stay at 1 gh --paginate process for both N=10 and 10N=100 labels.
  const readGitHub = (id: string) =>
    dispatcher.dispatch({
      id,
      authToken: '',
      method: 'hostedReview.labelCandidates',
      params: {
        repo: 'local',
        target: {
          provider: 'github',
          number: 7,
          prRepo: { host: 'github.com', owner: 'upstream', repo: 'app' }
        }
      }
    })
  const ndjson = (count: number) =>
    Array.from({ length: count }, (_, i) =>
      JSON.stringify({ name: `l-${i}`, color: 'abcdef' })
    ).join('\n')
  gh.mockResolvedValueOnce({ stdout: ndjson(10), stderr: '' })
  const ghSmall = await readGitHub('gh-n')
  expect(ghSmall).toMatchObject({ ok: true })
  expect(Reflect.get(ghSmall, 'result')).toHaveLength(10)
  expect(gh).toHaveBeenCalledTimes(1)

  gh.mockResolvedValueOnce({ stdout: ndjson(100), stderr: '' })
  const ghLarge = await readGitHub('gh-10n')
  expect(ghLarge).toMatchObject({ ok: true })
  expect(Reflect.get(ghLarge, 'result')).toHaveLength(100)
  expect(gh).toHaveBeenCalledTimes(2)
})

it('reads one reviewer snapshot and lists teams only when the viewer may', async () => {
  const repo: Repo = {
    id: 'fork',
    path: '/local/fork',
    displayName: 'Fork',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getRepos: () => [repo], getProjects: () => [] })
  )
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
  const prReply = (extra: Record<string, unknown>) => ({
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
            ...extra
          }
        }
      }
    }),
    stderr: ''
  })
  gh.mockResolvedValueOnce(
    prReply({
      author: { login: 'dev' },
      reviewRequests: {
        nodes: [
          { requestedReviewer: { __typename: 'User', login: 'Maya', avatarUrl: 'a' } },
          { requestedReviewer: { __typename: 'Team', slug: 'web', combinedSlug: 'acme/web' } }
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
    })
  )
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
  // Null or unknown RequestedReviewer union members omit reviewers instead of returning [].
  for (const nodes of [
    [{ requestedReviewer: { __typename: 'EnterpriseTeam' } }],
    [{ requestedReviewer: null }]
  ]) {
    gh.mockResolvedValueOnce(
      prReply({
        reviewRequests: { nodes, pageInfo: { hasNextPage: false } },
        latestReviews: { nodes: [], pageInfo: { hasNextPage: false } }
      })
    )
    const incomplete = await call('hostedReview.properties')
    expect(incomplete).toMatchObject({ ok: true, result: { canClose: true } })
    expect(Reflect.get(Reflect.get(incomplete, 'result'), 'reviewers')).toBeUndefined()
  }
  // Classic repo-only tokens without read:org retry without reviewer fields and keep access/labels.
  gh.mockRejectedValueOnce(
    Object.assign(new Error('gh: INSUFFICIENT_SCOPES'), {
      code: 1,
      stdout: JSON.stringify({
        errors: [
          {
            type: 'INSUFFICIENT_SCOPES',
            message:
              "The 'slug' field requires one of the following scopes: ['read:org', 'read:discussion']"
          }
        ]
      })
    })
  )
  gh.mockResolvedValueOnce(
    prReply({
      labels: { nodes: [{ name: 'bug', color: 'd73a4a' }], pageInfo: { hasNextPage: false } }
    })
  )
  const fallback = await call('hostedReview.properties')
  expect(fallback).toMatchObject({
    ok: true,
    result: { canClose: true, canEditLabels: true, labels: [{ name: 'bug', color: 'd73a4a' }] }
  })
  expect(Reflect.get(Reflect.get(fallback, 'result'), 'reviewers')).toBeUndefined()
  expect(gh.mock.calls.at(-1)?.[0]).not.toEqual(
    expect.arrayContaining([expect.stringContaining('reviewRequests')])
  )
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

it('keeps GitLab reviewer ids, authorizes candidate hosts, and sends 0 to clear reviewers', async () => {
  _resetKnownHostsCache()
  const repo: Repo = {
    id: 'local',
    path: '/local/app',
    displayName: 'App',
    badgeColor: '#000',
    addedAt: 0
  }
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({ getRepos: () => [repo], getProjects: () => [] })
  )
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
  const target = {
    provider: 'gitlab',
    number: 7,
    projectRef: { host: 'gitlab.example:8443', path: 'team/app' }
  }
  const read = (method: string, override = target) =>
    dispatcher.dispatch({
      id: method,
      authToken: '',
      method,
      params: { repo: 'local', target: override }
    })
  glab.mockResolvedValueOnce({ stdout: 'gitlab.example:8443:\n', stderr: '' })
  glab.mockResolvedValueOnce({ stdout: mr('gid://gitlab/User/42'), stderr: '' })
  await expect(read('hostedReview.properties')).resolves.toMatchObject({
    ok: true,
    result: {
      allowsMultipleReviewers: false,
      reviewers: [{ kind: 'user', login: 'maya', id: 42, state: 'APPROVED' }]
    }
  })
  // An id GitLab can't take back in a write leaves the snapshot out rather than incomplete.
  glab.mockResolvedValueOnce({ stdout: mr('gid://gitlab/Bot/x'), stderr: '' })
  const partial = await read('hostedReview.properties')
  expect(Reflect.get(Reflect.get(partial, 'result'), 'reviewers')).toBeUndefined()

  // Reviewer candidates authorize the host in repo context, pin GITLAB_HOST, and dedupe inherited members.
  glab.mockResolvedValueOnce({
    stdout:
      'HTTP/1.1 200 OK\r\nX-Next-Page: \r\n\r\n[{"id":42,"username":"maya","avatar_url":"a"},{"id":42,"username":"maya","avatar_url":"a"}]',
    stderr: ''
  })
  await expect(read('hostedReview.reviewerCandidates')).resolves.toMatchObject({
    ok: true,
    result: { users: [{ id: 42, login: 'maya', avatarUrl: 'a' }], teams: null }
  })
  const [membersArgs, membersOpts] = glab.mock.calls.at(-1) ?? []
  expect(membersArgs).toEqual(
    expect.arrayContaining([
      'api',
      '-i',
      '--hostname',
      'gitlab.example:8443',
      'projects/team%2Fapp/members/all?per_page=100&page=1'
    ])
  )
  expect(membersOpts?.signal).toBeInstanceOf(AbortSignal)
  expect(membersOpts?.env?.GITLAB_HOST).toBe('gitlab.example:8443')

  // Unconfigured gitlab.com must not be synthesized unconditionally for explicit-host candidate reads.
  glab.mockRejectedValueOnce(new Error('no default host'))
  glab.mockRejectedValueOnce(new Error('not logged in'))
  await expect(
    read('hostedReview.reviewerCandidates', {
      ...target,
      projectRef: { host: 'gitlab.com', path: 'team/app' }
    })
  ).resolves.toMatchObject({ ok: false })

  // Clearing the last GitLab reviewer sends reviewer_ids=0 on the pinned authorized host.
  glab.mockResolvedValueOnce({ stdout: '{"reviewers":[{"id":7,"username":"a"}]}', stderr: '' })
  glab.mockResolvedValueOnce({ stdout: '{"reviewers":[]}', stderr: '' })
  await updateMRReviewers('/local/app', 7, [7, 42], undefined, null, target.projectRef)
  await updateMRReviewers('/local/app', 7, [], undefined, null, target.projectRef)
  const [setArgs, setOpts] = glab.mock.calls.at(-2) ?? []
  const [clearArgs, clearOpts] = glab.mock.calls.at(-1) ?? []
  expect(setArgs).toEqual(
    expect.arrayContaining(['--hostname', 'gitlab.example:8443', '-f', 'reviewer_ids=7,42'])
  )
  expect(clearArgs).toEqual(
    expect.arrayContaining(['--hostname', 'gitlab.example:8443', '-f', 'reviewer_ids=0'])
  )
  expect(setOpts?.env?.GITLAB_HOST).toBe('gitlab.example:8443')
  expect(clearOpts?.env?.GITLAB_HOST).toBe('gitlab.example:8443')
})
