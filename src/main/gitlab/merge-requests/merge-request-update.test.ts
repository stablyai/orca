import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { UpdateMr } from '#shared/rpc-contract/source-control/gitlab-params'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import {
  invalidateHostedReviewBranchCache,
  readHostedReviewBranchCache
} from '../../source-control/hosted-review-branch-cache'
import { _resetKnownHostsCache } from '../projects/gitlab-known-host-probe'
import { readGitLabReviewAccess } from './merge-request-access'
import { readGitLabReviewerCandidates } from '../projects/project-label-and-member-lookup'
import { updateMRReviewers } from './merge-request-review-mutations'
import { resolveExactGitLabReviewProject } from './merge-request-project-resolution'
import { updateMR } from './merge-request-update'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

const originalGitLabHost = process.env.GITLAB_HOST

const draftReply = (iid: string, draft: boolean, errors: string[] = []) => ({
  stdout: JSON.stringify({
    data: { mergeRequestSetDraft: { mergeRequest: { iid, draft }, errors } }
  }),
  stderr: ''
})

const accessReply = (iid: string) => ({
  stdout: JSON.stringify({
    data: {
      project: {
        mergeRequest: {
          iid,
          allowsMultipleReviewers: true,
          userPermissions: { updateMergeRequest: true, adminMergeRequest: false }
        }
      }
    }
  }),
  stderr: ''
})

beforeEach(() => {
  _resetKnownHostsCache()
  vi.mocked(glabExecFileAsync).mockReset()
  delete process.env.GITLAB_HOST
})

afterEach(() => {
  if (originalGitLabHost === undefined) {
    delete process.env.GITLAB_HOST
  } else {
    process.env.GITLAB_HOST = originalGitLabHost
  }
  vi.restoreAllMocks()
  _resetKnownHostsCache()
})

it('decodes the draft update and requires confirmation before reporting success', async () => {
  const { iid, updates, projectRef } = UpdateMr.parse({
    repo: 'id:fork',
    iid: 7,
    updates: { draft: true },
    projectRef: { host: ' GitLab.Example:8443 ', path: ' base/app ' }
  })
  const apply = () => updateMR('/repo', iid, updates, undefined, null, projectRef)
  const glab = vi.mocked(glabExecFileAsync)
  glab.mockResolvedValueOnce({ stdout: 'gitlab.example:8443:\ngitlab.example:\n', stderr: '' })
  glab.mockResolvedValueOnce(draftReply('7', true))
  await expect(apply()).resolves.toEqual({ ok: true })
  expect(glab).toHaveBeenLastCalledWith(
    [
      'api',
      '--hostname',
      'gitlab.example:8443',
      'graphql',
      '-i',
      '-f',
      'query=mutation { mergeRequestSetDraft(input: { projectPath: "base/app", iid: "7", draft: true }) { mergeRequest { iid draft } errors } }'
    ],
    expect.objectContaining({
      cwd: '/repo',
      idempotent: false,
      env: expect.objectContaining({ GITLAB_HOST: 'gitlab.example:8443' })
    })
  )

  glab.mockResolvedValueOnce(draftReply('8', true))
  await expect(apply()).resolves.toMatchObject({ ok: false })
  glab.mockResolvedValueOnce(draftReply('7', false))
  await expect(apply()).resolves.toMatchObject({ ok: false })
  glab.mockResolvedValueOnce(draftReply('7', true, ['Write denied']))
  await expect(apply()).resolves.toMatchObject({ ok: false })
  glab.mockRejectedValueOnce(
    Object.assign(new Error('HTTP 404'), {
      code: 1,
      stdout: 'HTTP/2 404\r\n\r\n',
      stderr: 'HTTP 404'
    })
  )
  await expect(apply()).resolves.toMatchObject({
    ok: false,
    error: expect.stringContaining('does not support')
  })
  await expect(
    updateMR('/repo', iid, { ...updates, body: 'Mixed' }, undefined, null, projectRef)
  ).resolves.toMatchObject({ ok: false, error: expect.stringContaining('separate update') })
  const apiCallsBeforeRefusal = glab.mock.calls.filter((call) => call[0]?.[0] === 'api').length
  await expect(
    updateMR('/repo', iid, updates, undefined, null, {
      host: 'unconfigured.example',
      path: 'base/app'
    })
  ).resolves.toMatchObject({ ok: false, errorCode: 'gitlab.projectUnresolved' })
  expect(glab.mock.calls.filter((call) => call[0]?.[0] === 'api')).toHaveLength(
    apiCallsBeforeRefusal
  )

  glab.mockRejectedValueOnce(
    Object.assign(new Error('HTTP 404'), { code: 1, stdout: 'HTTP/2 404\r\n\r\n' })
  )
  glab.mockResolvedValueOnce({ stdout: '{"title":"Draft: Existing title"}', stderr: '' })
  glab.mockResolvedValueOnce({ stdout: '{}', stderr: '' })
  await expect(
    updateMR('/repo', iid, { readyForReview: true }, undefined, null, {
      host: 'gitlab.example',
      path: 'base/app'
    })
  ).resolves.toEqual({ ok: true })
  expect(glab).toHaveBeenLastCalledWith(
    [
      'api',
      '--hostname',
      'gitlab.example',
      '-X',
      'PUT',
      'projects/base%2Fapp/merge_requests/7',
      '-f',
      'title=Existing title'
    ],
    expect.objectContaining({
      cwd: '/repo',
      env: expect.objectContaining({ GITLAB_HOST: 'gitlab.example' })
    })
  )
})

it('refuses gitlab.com under corporate env-token credentials and honors execution-context pinning', async () => {
  let envToken = 'corp-token'
  const glab = vi.mocked(glabExecFileAsync)
  glab.mockImplementation(async (args: string[]) => {
    const command = args.join(' ')
    if (command === 'config get host') {
      return { stdout: 'gitlab.corp\n', stderr: '' }
    }
    if (command.startsWith('config get token')) {
      return { stdout: `${envToken}\n`, stderr: '' }
    }
    if (args[0] === 'auth' && args[1] === 'status') {
      const host = args[2]?.replace('--hostname=', '') ?? 'gitlab.corp'
      const login =
        host === 'gitlab.corp' || host === 'gitlab.com'
          ? `  ✓ Logged in to ${host} as alice (config)`
          : '  ! No token found'
      return { stdout: `${host}\n${login}\n`, stderr: '' }
    }
    if (args[0] === 'api') {
      return args.includes('-i') ? draftReply('7', true) : accessReply('7')
    }
    throw new Error(`unexpected glab call: ${command}`)
  })

  const gitlabCom = { host: 'gitlab.com', path: 'base/app' }
  await expect(
    readGitLabReviewAccess('/repo', { provider: 'gitlab', number: 7, projectRef: gitlabCom }, null)
  ).rejects.toThrow('Could not resolve the GitLab merge request project.')
  await expect(
    updateMR('/repo', 7, { draft: true }, undefined, null, gitlabCom)
  ).resolves.toMatchObject({ ok: false, errorCode: 'gitlab.projectUnresolved' })
  expect(glab.mock.calls.some((call) => call[0]?.[0] === 'api')).toBe(false)

  _resetKnownHostsCache()
  envToken = ''
  vi.spyOn(process, 'platform', 'get').mockReturnValue('win32')
  const wslRepo = '\\\\wsl.localhost\\Ubuntu\\home\\alice\\repo'
  for (const projectRef of [gitlabCom, { host: 'gitlab.corp', path: 'base/app' }]) {
    await expect(
      readGitLabReviewAccess(wslRepo, { provider: 'gitlab', number: 7, projectRef }, null)
    ).rejects.toThrow('Could not resolve the GitLab merge request project.')
    await expect(readGitLabReviewerCandidates(wslRepo, projectRef, null)).rejects.toThrow(
      'Could not resolve the GitLab merge request project.'
    )
    await expect(
      updateMR(wslRepo, 7, { draft: true }, undefined, null, projectRef)
    ).resolves.toMatchObject({ ok: false, errorCode: 'gitlab.projectUnresolved' })
  }
  // A project authorized in native glab must not carry its trust across into exact WSL reads.
  const nativeAuthorized = await resolveExactGitLabReviewProject('C:\\repo', gitlabCom, null)
  expect(nativeAuthorized).not.toBeNull()
  await expect(readGitLabReviewerCandidates(wslRepo, nativeAuthorized!, null)).rejects.toThrow(
    'Could not resolve the GitLab merge request project.'
  )
  expect(glab.mock.calls.some((call) => call[0]?.[0] === 'api')).toBe(false)
  // Existing withProjectRef actions still work for Windows WSL repos logged in on host glab.
  const gitlabCorp = { host: 'gitlab.corp', path: 'base/app' }
  await expect(
    updateMRReviewers(wslRepo, 7, [42], undefined, null, gitlabCorp)
  ).resolves.toMatchObject({ ok: true })
  await expect(
    updateMRReviewers(wslRepo, 7, [], undefined, null, gitlabCorp)
  ).resolves.toMatchObject({ ok: true })

  await expect(
    readGitLabReviewAccess(
      'C:\\repo',
      { provider: 'gitlab', number: 7, projectRef: gitlabCom },
      null
    )
  ).resolves.toMatchObject({ canChangeDraft: true })
  expect(glab).toHaveBeenLastCalledWith(
    [
      'api',
      '--hostname',
      'gitlab.com',
      'graphql',
      '-f',
      expect.stringContaining('fullPath: "base/app"')
    ],
    expect.objectContaining({
      cwd: 'C:\\repo',
      idempotent: true,
      env: expect.objectContaining({ GITLAB_HOST: 'gitlab.com' })
    })
  )
  await expect(
    updateMR('C:\\repo', 7, { draft: true }, undefined, null, gitlabCom)
  ).resolves.toEqual({ ok: true })
  expect(glab).toHaveBeenLastCalledWith(
    [
      'api',
      '--hostname',
      'gitlab.com',
      'graphql',
      '-i',
      '-f',
      expect.stringContaining('draft: true')
    ],
    expect.objectContaining({
      cwd: 'C:\\repo',
      idempotent: false,
      env: expect.objectContaining({ GITLAB_HOST: 'gitlab.com' })
    })
  )
})

it('allows web-port and env-only self-hosted targets for properties reads and draft updates', async () => {
  const glab = vi.mocked(glabExecFileAsync)
  glab.mockImplementation(async (args: string[]) => {
    if (args[0] === 'auth' && args[1] === 'status') {
      return {
        stdout: [
          'plain.example',
          '  ✓ Logged in to plain.example as alice (keyring)',
          '  ✓ REST API Endpoint: http://plain.example:8080/api/v4/'
        ].join('\n'),
        stderr: ''
      }
    }
    if (args[0] === 'config' && args[1] === 'get' && args[2] === 'host') {
      return { stdout: '', stderr: '' }
    }
    if (args[0] === 'api') {
      return args.includes('-i') ? draftReply('7', true) : accessReply('7')
    }
    throw new Error(`unexpected glab call: ${args.join(' ')}`)
  })

  const webPortRef = { host: 'plain.example:8080', path: 'base/app' }
  await expect(
    readGitLabReviewAccess('/repo', { provider: 'gitlab', number: 7, projectRef: webPortRef }, null)
  ).resolves.toMatchObject({ canChangeDraft: true, allowsMultipleReviewers: true })
  expect(glab).toHaveBeenLastCalledWith(
    [
      'api',
      '--hostname',
      'plain.example',
      'graphql',
      '-f',
      expect.stringContaining('fullPath: "base/app"')
    ],
    expect.objectContaining({
      cwd: '/repo',
      idempotent: true,
      env: expect.objectContaining({ GITLAB_HOST: 'plain.example' })
    })
  )
  await expect(updateMR('/repo', 7, { draft: true }, undefined, null, webPortRef)).resolves.toEqual(
    { ok: true }
  )
  expect(glab).toHaveBeenLastCalledWith(
    [
      'api',
      '--hostname',
      'plain.example',
      'graphql',
      '-i',
      '-f',
      expect.stringContaining('draft: true')
    ],
    expect.objectContaining({
      cwd: '/repo',
      idempotent: false,
      env: expect.objectContaining({ GITLAB_HOST: 'plain.example' })
    })
  )

  process.env.GITLAB_HOST = 'https://env-only.example:8443'
  const envOnlyRef = { host: 'env-only.example:8443', path: 'base/app' }
  await expect(
    readGitLabReviewAccess('/repo', { provider: 'gitlab', number: 7, projectRef: envOnlyRef }, null)
  ).resolves.toMatchObject({ canChangeDraft: true, allowsMultipleReviewers: true })
  expect(glab).toHaveBeenLastCalledWith(
    [
      'api',
      '--hostname',
      'env-only.example:8443',
      'graphql',
      '-f',
      expect.stringContaining('fullPath: "base/app"')
    ],
    expect.objectContaining({
      cwd: '/repo',
      idempotent: true,
      env: expect.objectContaining({ GITLAB_HOST: 'env-only.example:8443' })
    })
  )
  await expect(updateMR('/repo', 7, { draft: true }, undefined, null, envOnlyRef)).resolves.toEqual(
    { ok: true }
  )
  expect(glab).toHaveBeenLastCalledWith(
    [
      'api',
      '--hostname',
      'env-only.example:8443',
      'graphql',
      '-i',
      '-f',
      expect.stringContaining('draft: true')
    ],
    expect.objectContaining({
      cwd: '/repo',
      idempotent: false,
      env: expect.objectContaining({ GITLAB_HOST: 'env-only.example:8443' })
    })
  )
})

it('refuses missing exact targets without calling glab', async () => {
  const glab = vi.mocked(glabExecFileAsync)
  await expect(updateMR('/repo', 7, { draft: true }, undefined, null, null)).resolves.toMatchObject(
    { ok: false, errorCode: 'gitlab.projectUnresolved' }
  )
  await expect(
    updateMR('/repo', 7, { draft: true }, undefined, null, undefined)
  ).resolves.toMatchObject({ ok: false, errorCode: 'gitlab.projectUnresolved' })
  await expect(
    readGitLabReviewAccess(
      '/repo',
      { provider: 'gitlab', number: 7, projectRef: { host: ' ', path: 'base/app' } },
      null
    )
  ).rejects.toThrow('Could not resolve the GitLab merge request project.')
  await expect(
    readGitLabReviewAccess(
      '/repo',
      { provider: 'gitlab', number: 7, projectRef: { host: 'plain.example', path: ' ' } },
      null
    )
  ).rejects.toThrow('Could not resolve the GitLab merge request project.')
  expect(glab).not.toHaveBeenCalled()
})

it('coalesces concurrent default-host lookups for unknown-host reads and draft writes', async () => {
  const glab = vi.mocked(glabExecFileAsync)
  const unknownRef = { host: 'unknown.example', path: 'base/app' }
  const installMock = () => {
    glab.mockReset()
    glab.mockImplementation(async (args: string[]) => {
      await new Promise<void>((resolve) => setImmediate(resolve))
      const command = args.join(' ')
      if (command === 'auth status') {
        return {
          stdout: 'gitlab.corp\n  ✓ Logged in to gitlab.corp as alice (keyring)\n',
          stderr: ''
        }
      }
      if (command === 'config get host') {
        return { stdout: 'gitlab.corp\n', stderr: '' }
      }
      if (command === 'config get token --host orca.invalid') {
        return { stdout: 'corp-token\n', stderr: '' }
      }
      throw new Error(`unexpected glab call: ${command}`)
    })
  }
  const counts = () => ({
    authStatus: glab.mock.calls.filter(([args]) => args.join(' ') === 'auth status').length,
    configGetHost: glab.mock.calls.filter(([args]) => args.join(' ') === 'config get host').length,
    configGetToken: glab.mock.calls.filter(
      ([args]) => args.join(' ') === 'config get token --host orca.invalid'
    ).length,
    api: glab.mock.calls.filter(([args]) => args[0] === 'api').length
  })

  for (const n of [10, 100]) {
    _resetKnownHostsCache()
    installMock()
    const readResults = await Promise.allSettled(
      Array.from({ length: n }, () =>
        readGitLabReviewAccess(
          '/repo',
          { provider: 'gitlab', number: 7, projectRef: unknownRef },
          null
        )
      )
    )
    expect(readResults.every((result) => result.status === 'rejected')).toBe(true)
    expect(counts()).toEqual({ authStatus: 1, configGetHost: 1, configGetToken: 1, api: 0 })

    _resetKnownHostsCache()
    installMock()
    const writeResults = await Promise.all(
      Array.from({ length: n }, () =>
        updateMR('/repo', 7, { draft: true }, undefined, null, unknownRef)
      )
    )
    expect(
      writeResults.every(
        (result) =>
          !result.ok && 'errorCode' in result && result.errorCode === 'gitlab.projectUnresolved'
      )
    ).toBe(true)
    expect(counts()).toEqual({ authStatus: 1, configGetHost: 1, configGetToken: 1, api: 0 })
  }
})

it('keeps what others wrote in a description since the edit started', async () => {
  let onGitLab = '- [x] cart\n- [ ] total\n\nCause (ana): rounding.'
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => {
    if (args[0] === 'auth') {
      return { stdout: 'gitlab.com\n  ✓ Logged in to gitlab.com as dev (keyring)', stderr: '' }
    }
    if (args.includes('PUT')) {
      onGitLab = String(args.at(-1)).replace('description=', '')
    }
    return { stdout: JSON.stringify({ description: onGitLab }), stderr: '' }
  })

  const result = await updateMR(
    '/repo',
    7,
    { baseBody: '- [ ] cart\n- [ ] total', body: '- [ ] cart\n- [ ] total twice' },
    undefined,
    null,
    { host: 'gitlab.com', path: 'acme/project' }
  )

  expect(result).toEqual({ ok: true })
  expect(onGitLab).toBe('- [x] cart\n- [ ] total twice\n\nCause (ana): rounding.')
})

it('keeps unrelated branch-cache entries warm after successful and rejected GitLab reviewer PUTs', async () => {
  const glab = vi.mocked(glabExecFileAsync)
  const projectRef = { host: 'gitlab.example:8443', path: 'base/app' }
  glab.mockResolvedValueOnce({ stdout: 'gitlab.example:8443:\n', stderr: '' })
  await expect(
    resolveExactGitLabReviewProject('/repo-cache-30', projectRef, null)
  ).resolves.not.toBeNull()

  for (const count of [30, 300]) {
    const repoPath = `/repo-cache-${count}`
    const sweep = async () => {
      let calls = 0
      for (let i = 0; i < count; i += 1) {
        await readHostedReviewBranchCache(
          { repoPath, executionHostId: 'local', branch: `branch-${i}` },
          { headOid: `oid-${i}` },
          async () => ((calls += 1), null)
        )
      }
      return calls
    }
    try {
      expect(await sweep()).toBe(count)
      expect(await sweep()).toBe(0)
      glab.mockResolvedValueOnce({
        stdout: '{"reviewers":[{"id":42,"username":"maya"}]}',
        stderr: ''
      })
      await expect(
        updateMRReviewers(repoPath, 7, [42], undefined, null, projectRef)
      ).resolves.toMatchObject({ ok: true, reviewers: [{ id: 42, username: 'maya' }] })
      expect(await sweep()).toBe(0)
      glab.mockRejectedValueOnce(new Error('HTTP 500'))
      await expect(
        updateMRReviewers(repoPath, 7, [], undefined, null, projectRef)
      ).resolves.toMatchObject({ ok: false })
      expect(await sweep()).toBe(0)
    } finally {
      invalidateHostedReviewBranchCache(repoPath, 'local')
    }
  }
})

it('never lets an approval value pick another GitLab endpoint', async () => {
  const updates = JSON.parse('{"approval":"../../../projects/1/merge_requests/2/approve"}')

  await expect(
    updateMR('/repo', 1, updates, undefined, null, { host: 'git.internal', path: 'g/p' })
  ).resolves.toEqual({ ok: false, error: 'Unknown merge request approval action' })
  expect(glabExecFileAsync).not.toHaveBeenCalled()
})

it('never approves without the commit the reviewer saw', async () => {
  const project = { host: 'git.internal', path: 'g/p' }
  for (const expectedHeadSha of [undefined, '', 'abc123']) {
    await expect(
      updateMR('/repo', 1, { approval: 'approve', expectedHeadSha }, undefined, null, project)
    ).resolves.toEqual({
      ok: false,
      error: 'The reviewed commit is unknown. Refresh the merge request, then approve again.'
    })
  }
  expect(glabExecFileAsync).not.toHaveBeenCalled()
})

it("approves on the review's host, not the one the checkout points at", async () => {
  vi.mocked(glabExecFileAsync).mockImplementation(async (args) => ({
    stdout:
      args[0] === 'auth' ? 'git.internal\n  ✓ Logged in to git.internal as dev (keyring)' : '{}',
    stderr: ''
  }))
  const expectedHeadSha = 'a'.repeat(40)

  await expect(
    updateMR('/repo', 1, { approval: 'approve', expectedHeadSha }, undefined, null, {
      host: 'git.internal',
      path: 'g/p'
    })
  ).resolves.toEqual({ ok: true })
  expect(vi.mocked(glabExecFileAsync).mock.lastCall?.[0]).toEqual(
    expect.arrayContaining(['--hostname', 'git.internal', `sha=${expectedHeadSha}`])
  )
})
