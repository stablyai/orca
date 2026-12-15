import { expect, it, vi } from 'vitest'
import type { Repo } from '../../../../shared/repository/repo-types'
import { ghExecFileAsync } from '../../../git/command-runner/hosted-cli/gh-exec-file'
import { glabExecFileAsync } from '../../../git/command-runner/hosted-cli/glab-exec-file'
import type { OrcaRuntimeService } from '../../orca-runtime'
import { RpcDispatcher } from '../../rpc/dispatcher'
import { HOSTED_REVIEW_METHODS } from '../../rpc/methods/source-control/reviews/hosted-review'
import { LazyRuntimeHostedReviewCommands } from '../../repositories/lazy-runtime-repository-review-commands'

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
  const commands = new LazyRuntimeHostedReviewCommands({
    resolveRepo: async (selector) => {
      if (selector === 'id:fork') {
        return local
      }
      if (selector === 'id:remote') {
        return ssh
      }
      throw new Error('repo_not_found')
    },
    resolveTarget: async () => {
      throw new Error('unexpected worktree lookup')
    },
    getExecutionOptions: () => undefined,
    recordCreated: () => {}
  })
  const dispatcher = new RpcDispatcher({
    runtime: {
      getRuntimeId: () => 'fixture',
      getHostedReviewProperties: commands.getHostedReviewProperties
    } as unknown as OrcaRuntimeService,
    methods: HOSTED_REVIEW_METHODS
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

  vi.mocked(glabExecFileAsync).mockResolvedValueOnce({
    stdout:
      '{"data":{"project":{"mergeRequest":{"iid":"7","allowsMultipleReviewers":false,"userPermissions":{"updateMergeRequest":true,"adminMergeRequest":false}}}}}',
    stderr: ''
  })
  await expect(
    read('remote', {
      provider: 'gitlab',
      number: 7,
      projectRef: { host: 'gitlab.example', path: 'upstream/tools/app' }
    })
  ).resolves.toMatchObject({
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
      'gitlab.example',
      'graphql',
      '-f',
      expect.stringContaining('fullPath: "upstream/tools/app"')
    ],
    { idempotent: true }
  )
})
