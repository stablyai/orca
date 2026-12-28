import { expect, it, vi } from 'vitest'
import { UpdateMr } from '../../../shared/rpc-contract/source-control/gitlab-params'
import { glabExecFileAsync } from '../../git/command-runner/hosted-cli/glab-exec-file'
import { updateMR } from './merge-request-update'

vi.mock('../../git/command-runner/hosted-cli/glab-exec-file', () => ({
  glabExecFileAsync: vi.fn()
}))

it('decodes the draft update and requires confirmation before reporting success', async () => {
  const { iid, updates, projectRef } = UpdateMr.parse({
    repo: 'id:fork',
    iid: 7,
    updates: { draft: true },
    projectRef: { host: ' GitLab.Example:8443 ', path: ' base/app ' }
  })
  const apply = () => updateMR('/repo', iid, updates, undefined, null, projectRef)
  const reply = (iid: string, draft: boolean, errors: string[] = []) => ({
    stdout: JSON.stringify({
      data: { mergeRequestSetDraft: { mergeRequest: { iid, draft }, errors } }
    }),
    stderr: ''
  })
  const glab = vi.mocked(glabExecFileAsync)
  glab.mockResolvedValueOnce({ stdout: 'gitlab.example:8443:\ngitlab.example:\n', stderr: '' })
  glab.mockResolvedValueOnce(reply('7', true))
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

  glab.mockResolvedValueOnce(reply('8', true))
  await expect(apply()).resolves.toMatchObject({ ok: false })
  glab.mockResolvedValueOnce(reply('7', false))
  await expect(apply()).resolves.toMatchObject({ ok: false })
  glab.mockResolvedValueOnce(reply('7', true, ['Write denied']))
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
  await expect(
    updateMR('/repo', iid, updates, undefined, null, {
      host: 'unconfigured.example',
      path: 'base/app'
    })
  ).resolves.toMatchObject({ ok: false, errorCode: 'gitlab.projectUnresolved' })
  expect(glab).toHaveBeenCalledTimes(6)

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
